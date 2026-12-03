const std = @import("std");
const Io = std.Io;

pub const PathError = error{
    InvalidPath,
    OutOfMemory,
};

/// Resolves a relative path safely inside `root_path`, rejecting traversal (`..`),
/// drive prefixes, leading slashes, and null bytes. Caller owns returned slice.
pub fn resolveSafe(
    gpa: std.mem.Allocator,
    root_path: []const u8,
    rel_path: []const u8,
) PathError![]u8 {
    if (rel_path.len == 0) return error.InvalidPath;
    if (rel_path[0] == '/' or rel_path[0] == '\\') return error.InvalidPath;

    // Reject Windows drive letters like "C:..." or null bytes
    if (rel_path.len >= 2 and rel_path[1] == ':') return error.InvalidPath;
    for (rel_path) |ch| {
        if (ch == 0) return error.InvalidPath;
    }

    var parts: std.ArrayList([]const u8) = .empty;
    defer parts.deinit(gpa);
    try parts.append(gpa, root_path);

    var it = std.mem.tokenizeAny(u8, rel_path, "/\\");
    var count: usize = 0;
    while (it.next()) |seg| {
        if (std.mem.eql(u8, seg, ".") or std.mem.eql(u8, seg, "..")) {
            return error.InvalidPath;
        }
        try parts.append(gpa, seg);
        count += 1;
    }
    if (count == 0) return error.InvalidPath;

    return std.fs.path.join(gpa, parts.items);
}

/// Generates a lowercase RFC 4122 UUID v4 string (36 chars).
pub fn generateUuidV4(io: Io, out: *[36]u8) []const u8 {
    var b: [16]u8 = undefined;
    io.random(&b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;

    const hex = "0123456789abcdef";
    const dash_pos = [_]usize{ 8, 13, 18, 23 };
    var out_idx: usize = 0;
    for (b) |byte| {
        for (dash_pos) |dp| {
            if (out_idx == dp) {
                out[out_idx] = '-';
                out_idx += 1;
            }
        }
        out[out_idx] = hex[byte >> 4];
        out[out_idx + 1] = hex[byte & 0x0f];
        out_idx += 2;
    }
    return out[0..36];
}

pub fn bytesToLowerHex(bytes: []const u8, out: []u8) []const u8 {
    const hex = "0123456789abcdef";
    for (bytes, 0..) |b, i| {
        out[i * 2] = hex[b >> 4];
        out[i * 2 + 1] = hex[b & 0x0f];
    }
    return out[0 .. bytes.len * 2];
}

/// Validates a workspace ID for safe directory creation (`[a-zA-Z0-9_-]{1,64}`).
pub fn isValidWorkspaceId(ws_id: []const u8) bool {
    if (ws_id.len == 0 or ws_id.len > 64) return false;
    for (ws_id) |ch| {
        const ok = (ch >= 'a' and ch <= 'z') or
            (ch >= 'A' and ch <= 'Z') or
            (ch >= '0' and ch <= '9') or
            ch == '-' or ch == '_';
        if (!ok) return false;
    }
    return true;
}

/// Sanitizes an optional file name suffix to strictly safe ASCII `[a-zA-Z0-9._-]` (up to 80 chars),
/// rejecting leading dots or `..` sequences. Returns slice into `out`.
pub fn sanitizeDiskSuffix(raw: []const u8, out: *[80]u8) []const u8 {
    var len: usize = 0;
    var prev_dot = false;
    for (raw) |ch| {
        if (len >= out.len) break;
        const allowed = (ch >= 'a' and ch <= 'z') or
            (ch >= 'A' and ch <= 'Z') or
            (ch >= '0' and ch <= '9') or
            ch == '-' or ch == '_' or ch == '.';
        const c: u8 = if (allowed) ch else '_';
        if (c == '.') {
            if (len == 0 or prev_dot) continue;
            prev_dot = true;
        } else {
            prev_dot = false;
        }
        out[len] = c;
        len += 1;
    }
    while (len > 0 and (out[len - 1] == '.' or out[len - 1] == '_')) {
        len -= 1;
    }
    return out[0..len];
}

test "resolveSafe blocks traversal" {
    const alloc = std.testing.allocator;
    try std.testing.expectError(error.InvalidPath, resolveSafe(alloc, "/data/storage", "../secret"));
    try std.testing.expectError(error.InvalidPath, resolveSafe(alloc, "/data/storage", "blobs/../../etc/passwd"));
    try std.testing.expectError(error.InvalidPath, resolveSafe(alloc, "/data/storage", "/etc/passwd"));

    const ok = try resolveSafe(alloc, "/data/storage", "blobs/ab/file1");
    defer alloc.free(ok);
    try std.testing.expect(std.mem.endsWith(u8, ok, "file1"));

    try std.testing.expect(isValidWorkspaceId("11111111-2222-4333-8444-555555555555"));
    try std.testing.expect(!isValidWorkspaceId("../escape"));
    try std.testing.expect(!isValidWorkspaceId("a/b"));

    var suffix_buf: [80]u8 = undefined;
    try std.testing.expectEqualStrings("contrato.pdf", sanitizeDiskSuffix("contrato.pdf", &suffix_buf));
    try std.testing.expectEqualStrings("a_b.txt", sanitizeDiskSuffix("..a/b.txt", &suffix_buf));
}
