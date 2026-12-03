const std = @import("std");
const config = @import("../core/config.zig");
const path_guard = @import("../core/path_guard.zig");

const Io = std.Io;
const Dir = Io.Dir;
const Sha256 = std.crypto.hash.sha2.Sha256;

pub const BlobMeta = struct {
    disk_path: []u8,
    size_bytes: u64,
    sha256_hex: [64]u8,
};

pub const ByteRange = struct {
    start: u64,
    end: u64,
    is_partial: bool,
};

fn computeFileSha256(io: Io, abs_path: []const u8) !struct { size: u64, hex: [64]u8 } {
    const file = try Dir.cwd().openFile(io, abs_path, .{ .mode = .read_only });
    defer file.close(io);

    const st = try file.stat(io);
    var hasher = Sha256.init(.{});
    var buf: [config.STREAM_BUF_SIZE]u8 = undefined;
    var offset: u64 = 0;

    while (true) {
        const n = try file.readPositional(io, &.{&buf}, offset);
        if (n == 0) break;
        hasher.update(buf[0..n]);
        offset += n;
    }

    var digest: [32]u8 = undefined;
    hasher.final(&digest);
    var hex: [64]u8 = undefined;
    _ = path_guard.bytesToLowerHex(&digest, &hex);
    return .{ .size = st.size, .hex = hex };
}

/// Finalizes a `.part` upload: streams SHA-256 over the file and atomically moves it
/// into `blobs/<prefix>/<uuid>`. Caller owns `result.disk_path`.
pub fn finalizePartToBlob(ctx: *config.StorageContext, temp_rel_path: []const u8) !BlobMeta {
    try ctx.ensureSubdirs();
    const abs_temp = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, temp_rel_path);
    defer ctx.gpa.free(abs_temp);

    ctx.acquireIo();
    defer ctx.releaseIo();

    const hashed = try computeFileSha256(ctx.io, abs_temp);

    var uuid_buf: [36]u8 = undefined;
    const uuid = path_guard.generateUuidV4(ctx.io, &uuid_buf);
    const prefix = uuid[0..2];

    const rel_dir = try std.fmt.allocPrint(ctx.gpa, "blobs/{s}", .{prefix});
    defer ctx.gpa.free(rel_dir);
    const abs_dir = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, rel_dir);
    defer ctx.gpa.free(abs_dir);
    try Dir.cwd().createDirPath(ctx.io, abs_dir);

    const disk_path = try std.fmt.allocPrint(ctx.gpa, "blobs/{s}/{s}", .{ prefix, uuid });
    errdefer ctx.gpa.free(disk_path);

    const abs_final = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, disk_path);
    defer ctx.gpa.free(abs_final);

    try Dir.rename(Dir.cwd(), abs_temp, Dir.cwd(), abs_final, ctx.io);

    return .{
        .disk_path = disk_path,
        .size_bytes = hashed.size,
        .sha256_hex = hashed.hex,
    };
}

/// Streams an incoming body directly to a new blob file (`blobs/<prefix>/<uuid>`),
/// returning its relative disk path, byte length, and SHA-256 hex digest.
pub fn writeBlobFromReader(ctx: *config.StorageContext, reader: *Io.Reader) !BlobMeta {
    try ctx.ensureSubdirs();

    var uuid_buf: [36]u8 = undefined;
    const uuid = path_guard.generateUuidV4(ctx.io, &uuid_buf);
    const prefix = uuid[0..2];

    const rel_dir = try std.fmt.allocPrint(ctx.gpa, "blobs/{s}", .{prefix});
    defer ctx.gpa.free(rel_dir);
    const abs_dir = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, rel_dir);
    defer ctx.gpa.free(abs_dir);
    try Dir.cwd().createDirPath(ctx.io, abs_dir);

    const disk_path = try std.fmt.allocPrint(ctx.gpa, "blobs/{s}/{s}", .{ prefix, uuid });
    errdefer ctx.gpa.free(disk_path);

    const abs_final = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, disk_path);
    defer ctx.gpa.free(abs_final);

    ctx.acquireIo();
    defer ctx.releaseIo();

    const file = try Dir.cwd().createFile(ctx.io, abs_final, .{ .truncate = true });
    defer file.close(ctx.io);

    var hasher = Sha256.init(.{});
    var written: u64 = 0;
    var buf: [config.STREAM_BUF_SIZE]u8 = undefined;

    while (true) {
        const n = try reader.readSliceShort(&buf);
        if (n == 0) break;
        const slice = buf[0..n];
        hasher.update(slice);

        var off: usize = 0;
        while (off < slice.len) {
            const w = try file.writePositional(ctx.io, &.{slice[off..]}, written + off);
            if (w == 0) return error.WriteFailed;
            off += w;
        }
        written += n;
    }
    try file.sync(ctx.io);

    var digest: [32]u8 = undefined;
    hasher.final(&digest);
    var hex: [64]u8 = undefined;
    _ = path_guard.bytesToLowerHex(&digest, &hex);

    return .{
        .disk_path = disk_path,
        .size_bytes = written,
        .sha256_hex = hex,
    };
}

pub fn statBlob(ctx: *config.StorageContext, rel_path: []const u8) !u64 {
    const abs_path = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, rel_path);
    defer ctx.gpa.free(abs_path);
    const st = try Dir.cwd().statFile(ctx.io, abs_path, .{});
    return st.size;
}

pub fn deleteBlob(ctx: *config.StorageContext, rel_path: []const u8) bool {
    const abs_path = path_guard.resolveSafe(ctx.gpa, ctx.root_path, rel_path) catch return false;
    defer ctx.gpa.free(abs_path);
    Dir.cwd().deleteFile(ctx.io, abs_path) catch return false;
    return true;
}

pub fn parseHttpRange(header: ?[]const u8, total_size: u64) ?ByteRange {
    const raw = header orelse return .{
        .start = 0,
        .end = if (total_size > 0) total_size - 1 else 0,
        .is_partial = false,
    };
    if (total_size == 0) return .{ .start = 0, .end = 0, .is_partial = false };
    if (!std.mem.startsWith(u8, raw, "bytes=")) {
        return .{ .start = 0, .end = total_size - 1, .is_partial = false };
    }
    const spec = raw["bytes=".len..];
    const dash = std.mem.findScalar(u8, spec, '-') orelse return null;
    const start_str = spec[0..dash];
    const end_str = spec[dash + 1 ..];

    const start: u64 = if (start_str.len > 0)
        std.fmt.parseInt(u64, start_str, 10) catch return null
    else
        0;
    const end: u64 = if (end_str.len > 0)
        @min(std.fmt.parseInt(u64, end_str, 10) catch return null, total_size - 1)
    else
        total_size - 1;

    if (start > end or start >= total_size) return null;
    return .{ .start = start, .end = end, .is_partial = true };
}
