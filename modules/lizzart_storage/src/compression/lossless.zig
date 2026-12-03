const std = @import("std");
const config = @import("../core/config.zig");
const path_guard = @import("../core/path_guard.zig");

const Io = std.Io;
const Dir = Io.Dir;
const flate = std.compress.flate;
const Sha256 = std.crypto.hash.sha2.Sha256;

pub const CompressResult = struct {
    input_bytes: u64,
    output_bytes: u64,
    sha256_hex: [64]u8,
};

fn levelToOptions(level: u8) flate.Compress.Options {
    return switch (level) {
        1 => .level_1,
        2 => .level_2,
        3 => .level_3,
        4 => .level_4,
        5 => .level_5,
        6 => .level_6,
        7 => .level_7,
        8 => .level_8,
        9 => .level_9,
        else => .default,
    };
}

fn ensureParent(io: Io, abs_path: []const u8) void {
    if (std.fs.path.dirname(abs_path)) |parent| {
        if (parent.len > 0) Dir.cwd().createDirPath(io, parent) catch {};
    }
}

/// Losslessly compresses a file under `root_path` using native Zig GZIP (RFC 1952)
/// streaming with bounded memory and atomic replacement.
pub fn compressFileGzip(
    ctx: *config.StorageContext,
    src_rel: []const u8,
    dst_rel: []const u8,
    level: u8,
) !CompressResult {
    const src_abs = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, src_rel);
    defer ctx.gpa.free(src_abs);
    const dst_abs = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, dst_rel);
    defer ctx.gpa.free(dst_abs);

    ensureParent(ctx.io, dst_abs);
    const tmp_abs = try std.fmt.allocPrint(ctx.gpa, "{s}.tmp.gz", .{dst_abs});
    defer ctx.gpa.free(tmp_abs);

    ctx.acquireIo();
    defer ctx.releaseIo();

    const in_file = try Dir.cwd().openFile(ctx.io, src_abs, .{ .mode = .read_only });
    defer in_file.close(ctx.io);

    const out_file = try Dir.cwd().createFile(ctx.io, tmp_abs, .{ .truncate = true });
    errdefer {
        out_file.close(ctx.io);
        Dir.cwd().deleteFile(ctx.io, tmp_abs) catch {};
    }

    const out_buf = try ctx.gpa.alloc(u8, config.STREAM_BUF_SIZE);
    defer ctx.gpa.free(out_buf);
    var file_writer = out_file.writer(ctx.io, out_buf);

    const window_buf = try ctx.gpa.alloc(u8, flate.max_window_len);
    defer ctx.gpa.free(window_buf);

    // Heap-allocate Compress (~224 KB) so worker thread stacks remain small
    const comp = try ctx.gpa.create(flate.Compress);
    defer ctx.gpa.destroy(comp);
    comp.* = try flate.Compress.init(&file_writer.interface, window_buf, .gzip, levelToOptions(level));

    var read_buf: [config.STREAM_BUF_SIZE]u8 = undefined;
    var offset: u64 = 0;
    var input_bytes: u64 = 0;
    var hasher = Sha256.init(.{});

    while (true) {
        const n = try in_file.readPositional(ctx.io, &.{&read_buf}, offset);
        if (n == 0) break;
        const chunk = read_buf[0..n];
        hasher.update(chunk);
        try comp.writer.writeAll(chunk);
        offset += n;
        input_bytes += n;
    }

    try comp.finish();
    try file_writer.interface.flush();
    try out_file.sync(ctx.io);
    const out_stat = try out_file.stat(ctx.io);
    out_file.close(ctx.io);

    Dir.rename(Dir.cwd(), tmp_abs, Dir.cwd(), dst_abs, ctx.io) catch {
        Dir.cwd().deleteFile(ctx.io, dst_abs) catch {};
        try Dir.rename(Dir.cwd(), tmp_abs, Dir.cwd(), dst_abs, ctx.io);
    };

    var digest: [32]u8 = undefined;
    hasher.final(&digest);
    var hex: [64]u8 = undefined;
    _ = path_guard.bytesToLowerHex(&digest, &hex);

    return .{
        .input_bytes = input_bytes,
        .output_bytes = out_stat.size,
        .sha256_hex = hex,
    };
}

/// Losslessly decompresses a GZIP file under `root_path` back to its exact original bytes,
/// returning the reconstructed file's SHA-256 and byte length.
pub fn decompressFileGzip(
    ctx: *config.StorageContext,
    src_rel: []const u8,
    dst_rel: []const u8,
) !CompressResult {
    const src_abs = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, src_rel);
    defer ctx.gpa.free(src_abs);
    const dst_abs = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, dst_rel);
    defer ctx.gpa.free(dst_abs);

    ensureParent(ctx.io, dst_abs);
    const tmp_abs = try std.fmt.allocPrint(ctx.gpa, "{s}.tmp.raw", .{dst_abs});
    defer ctx.gpa.free(tmp_abs);

    ctx.acquireIo();
    defer ctx.releaseIo();

    const in_file = try Dir.cwd().openFile(ctx.io, src_abs, .{ .mode = .read_only });
    defer in_file.close(ctx.io);
    const in_stat = try in_file.stat(ctx.io);

    const out_file = try Dir.cwd().createFile(ctx.io, tmp_abs, .{ .truncate = true });
    errdefer {
        out_file.close(ctx.io);
        Dir.cwd().deleteFile(ctx.io, tmp_abs) catch {};
    }

    const in_buf = try ctx.gpa.alloc(u8, config.STREAM_BUF_SIZE);
    defer ctx.gpa.free(in_buf);
    var file_reader = in_file.reader(ctx.io, in_buf);

    const window_buf = try ctx.gpa.alloc(u8, flate.max_window_len);
    defer ctx.gpa.free(window_buf);

    const dec = try ctx.gpa.create(flate.Decompress);
    defer ctx.gpa.destroy(dec);
    dec.* = flate.Decompress.init(&file_reader.interface, .gzip, window_buf);

    var chunk_buf: [config.STREAM_BUF_SIZE]u8 = undefined;
    var written: u64 = 0;
    var hasher = Sha256.init(.{});

    while (true) {
        const n = try dec.reader.readSliceShort(&chunk_buf);
        if (n == 0) break;
        const slice = chunk_buf[0..n];
        hasher.update(slice);

        var off: usize = 0;
        while (off < slice.len) {
            const w = try out_file.writePositional(ctx.io, &.{slice[off..]}, written + off);
            if (w == 0) return error.WriteFailed;
            off += w;
        }
        written += n;
    }

    try out_file.sync(ctx.io);
    out_file.close(ctx.io);

    Dir.rename(Dir.cwd(), tmp_abs, Dir.cwd(), dst_abs, ctx.io) catch {
        Dir.cwd().deleteFile(ctx.io, dst_abs) catch {};
        try Dir.rename(Dir.cwd(), tmp_abs, Dir.cwd(), dst_abs, ctx.io);
    };

    var digest: [32]u8 = undefined;
    hasher.final(&digest);
    var hex: [64]u8 = undefined;
    _ = path_guard.bytesToLowerHex(&digest, &hex);

    return .{
        .input_bytes = in_stat.size,
        .output_bytes = written,
        .sha256_hex = hex,
    };
}
