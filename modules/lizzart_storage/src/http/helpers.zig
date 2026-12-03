const std = @import("std");
const http = std.http;

pub fn sendJson(req: *http.Server.Request, status: http.Status, body: []const u8) void {
    req.respond(body, .{
        .status = status,
        .extra_headers = &.{
            .{ .name = "content-type", .value = "application/json; charset=utf-8" },
        },
    }) catch {};
}

pub fn readJsonBody(req: *http.Server.Request, gpa: std.mem.Allocator, max_bytes: usize) ![]u8 {
    var transfer_buf: [8192]u8 = undefined;
    const reader = try req.readerExpectContinue(&transfer_buf);
    return reader.allocRemaining(gpa, .limited(max_bytes));
}

pub fn splitTarget(target: []const u8) struct { path: []const u8, query: []const u8 } {
    if (std.mem.findScalar(u8, target, '?')) |idx| {
        return .{ .path = target[0..idx], .query = target[idx + 1 ..] };
    }
    return .{ .path = target, .query = "" };
}

pub fn getQueryParam(query: []const u8, key: []const u8) ?[]const u8 {
    var it = std.mem.splitScalar(u8, query, '&');
    while (it.next()) |pair| {
        if (pair.len == 0) continue;
        if (std.mem.findScalar(u8, pair, '=')) |eq| {
            if (std.mem.eql(u8, pair[0..eq], key)) {
                return pair[eq + 1 ..];
            }
        }
    }
    return null;
}

pub fn getHeaderValue(req: *const http.Server.Request, name: []const u8) ?[]const u8 {
    var it = req.iterateHeaders();
    while (it.next()) |h| {
        if (std.ascii.eqlIgnoreCase(h.name, name)) {
            return h.value;
        }
    }
    return null;
}

fn hexVal(c: u8) ?u8 {
    if (c >= '0' and c <= '9') return c - '0';
    if (c >= 'a' and c <= 'f') return c - 'a' + 10;
    if (c >= 'A' and c <= 'F') return c - 'A' + 10;
    return null;
}

/// Decodes a percent-encoded query value. Caller owns returned slice.
pub fn percentDecode(gpa: std.mem.Allocator, encoded: []const u8) ![]u8 {
    var out: std.ArrayList(u8) = .empty;
    errdefer out.deinit(gpa);
    try out.ensureTotalCapacity(gpa, encoded.len);

    var i: usize = 0;
    while (i < encoded.len) {
        if (encoded[i] == '%' and i + 2 < encoded.len) {
            if (hexVal(encoded[i + 1])) |hi| {
                if (hexVal(encoded[i + 2])) |lo| {
                    try out.append(gpa, (hi << 4) | lo);
                    i += 3;
                    continue;
                }
            }
        } else if (encoded[i] == '+') {
            try out.append(gpa, ' ');
            i += 1;
            continue;
        }
        try out.append(gpa, encoded[i]);
        i += 1;
    }
    return out.toOwnedSlice(gpa);
}
