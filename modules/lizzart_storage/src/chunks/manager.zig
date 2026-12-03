const std = @import("std");
const config = @import("../core/config.zig");
const path_guard = @import("../core/path_guard.zig");

const Io = std.Io;
const Dir = Io.Dir;
const Sha256 = std.crypto.hash.sha2.Sha256;

pub const ChunkWriteError = error{
    InvalidPath,
    ChunkTooLarge,
    ExceedsTotalBytes,
    ChecksumMismatch,
    IoFailure,
    OutOfMemory,
};

pub const ChunkWriteResult = struct {
    bytes_written: u64,
    sha256_hex: [64]u8,
};

/// Creates an empty resumable `.part` file in `chunks/<uploadId>.part`.
/// Caller owns returned relative path slice.
pub fn createPartFile(ctx: *config.StorageContext, upload_id: []const u8) ![]u8 {
    try ctx.ensureSubdirs();

    // Ensure upload_id has no path separators
    for (upload_id) |ch| {
        if (ch == '/' or ch == '\\' or ch == '.' or ch == 0) return error.InvalidPath;
    }
    const rel_path = try std.fmt.allocPrint(ctx.gpa, "chunks/{s}.part", .{upload_id});
    errdefer ctx.gpa.free(rel_path);

    const abs_path = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, rel_path);
    defer ctx.gpa.free(abs_path);

    const file = try Dir.cwd().createFile(ctx.io, abs_path, .{ .truncate = false });
    file.close(ctx.io);
    return rel_path;
}

/// Truncates unconfirmed trailing bytes on a `.part` file after a power loss or crash
/// and flushes metadata/data with `sync()`.
pub fn truncatePartFile(ctx: *config.StorageContext, rel_path: []const u8, safe_size: u64) !void {
    const abs_path = try path_guard.resolveSafe(ctx.gpa, ctx.root_path, rel_path);
    defer ctx.gpa.free(abs_path);

    ctx.acquireIo();
    defer ctx.releaseIo();

    const file = try Dir.cwd().openFile(ctx.io, abs_path, .{ .mode = .read_write });
    defer file.close(ctx.io);
    try file.setLength(ctx.io, safe_size);
    try file.sync(ctx.io);
}

/// Streams an incoming HTTP chunk directly to disk at `offset` with zero full-chunk buffering,
/// computes SHA-256 on the fly, verifies `expected_sha256` if provided, and flushes with `sync()`.
pub fn writeChunkFromReader(
    ctx: *config.StorageContext,
    rel_path: []const u8,
    offset: u64,
    total_bytes: u64,
    max_chunk_bytes: u64,
    expected_sha256: ?[]const u8,
    reader: *Io.Reader,
) ChunkWriteError!ChunkWriteResult {
    ctx.ensureSubdirs() catch return error.IoFailure;
    const abs_path = path_guard.resolveSafe(ctx.gpa, ctx.root_path, rel_path) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        error.InvalidPath => return error.InvalidPath,
    };
    defer ctx.gpa.free(abs_path);

    ctx.acquireIo();
    defer ctx.releaseIo();

    const file = Dir.cwd().openFile(ctx.io, abs_path, .{ .mode = .read_write }) catch
        (Dir.cwd().createFile(ctx.io, abs_path, .{ .read = true, .truncate = false }) catch return error.IoFailure);
    defer file.close(ctx.io);

    var hasher = Sha256.init(.{});
    var written: u64 = 0;
    var buf: [config.STREAM_BUF_SIZE]u8 = undefined;

    while (true) {
        const n = reader.readSliceShort(&buf) catch return error.IoFailure;
        if (n == 0) break;

        if (written + n > max_chunk_bytes) {
            return error.ChunkTooLarge;
        }
        if (offset + written + n > total_bytes) {
            return error.ExceedsTotalBytes;
        }

        const slice = buf[0..n];
        hasher.update(slice);

        var slice_off: usize = 0;
        while (slice_off < slice.len) {
            const sub = slice[slice_off..];
            const w = file.writePositional(ctx.io, &.{sub}, offset + written + slice_off) catch return error.IoFailure;
            if (w == 0) return error.IoFailure;
            slice_off += w;
        }
        written += n;
    }

    var digest: [32]u8 = undefined;
    hasher.final(&digest);
    var hex_out: [64]u8 = undefined;
    _ = path_guard.bytesToLowerHex(&digest, &hex_out);

    if (expected_sha256) |exp| {
        if (exp.len > 0 and !std.ascii.eqlIgnoreCase(exp, &hex_out)) {
            file.setLength(ctx.io, offset) catch {};
            return error.ChecksumMismatch;
        }
    }

    file.sync(ctx.io) catch return error.IoFailure;

    return .{
        .bytes_written = written,
        .sha256_hex = hex_out,
    };
}

/// Removes a `.part` file quietly if it exists.
pub fn removePartFile(ctx: *config.StorageContext, rel_path: []const u8) void {
    const abs_path = path_guard.resolveSafe(ctx.gpa, ctx.root_path, rel_path) catch return;
    defer ctx.gpa.free(abs_path);
    Dir.cwd().deleteFile(ctx.io, abs_path) catch {};
}
