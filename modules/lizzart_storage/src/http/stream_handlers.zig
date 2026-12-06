const std = @import("std");
const config = @import("../core/config.zig");
const path_guard = @import("../core/path_guard.zig");
const chunks = @import("../chunks/manager.zig");
const blobs = @import("../blobs/store.zig");
const helpers = @import("helpers.zig");

const http = std.http;
const Dir = std.Io.Dir;

pub fn handleBlobRead(ctx: *config.StorageContext, req: *http.Server.Request, query: []const u8) void {
    const enc_path = helpers.getQueryParam(query, "path") orelse {
        helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"missing_path\"}");
        return;
    };
    const rel_path = helpers.percentDecode(ctx.gpa, enc_path) catch {
        helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"bad_path\"}");
        return;
    };
    defer ctx.gpa.free(rel_path);

    const abs_path = path_guard.resolveSafe(ctx.gpa, ctx.root_path, rel_path) catch {
        helpers.sendJson(req, .forbidden, "{\"ok\":false,\"error\":\"invalid_path\"}");
        return;
    };
    defer ctx.gpa.free(abs_path);

    const file = Dir.cwd().openFile(ctx.io, abs_path, .{ .mode = .read_only }) catch {
        helpers.sendJson(req, .not_found, "{\"ok\":false,\"error\":\"not_found\"}");
        return;
    };
    defer file.close(ctx.io);

    const st = file.stat(ctx.io) catch {
        helpers.sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"stat_failed\"}");
        return;
    };
    const range_hdr = helpers.getHeaderValue(req, "range");
    const range = blobs.parseHttpRange(range_hdr, st.size) orelse {
        var cr_buf: [64]u8 = undefined;
        const cr = std.fmt.bufPrint(&cr_buf, "bytes */{d}", .{st.size}) catch "bytes */0";
        req.respond("Range Not Satisfiable", .{
            .status = .range_not_satisfiable,
            .extra_headers = &.{.{ .name = "content-range", .value = cr }},
        }) catch {};
        return;
    };

    const chunk_len: u64 = if (st.size == 0) 0 else (range.end - range.start + 1);
    var cr_buf: [96]u8 = undefined;
    var hdrs_buf: [3]http.Header = undefined;
    var hdr_count: usize = 2;
    hdrs_buf[0] = .{ .name = "content-type", .value = "application/octet-stream" };
    hdrs_buf[1] = .{ .name = "accept-ranges", .value = "bytes" };

    if (range.is_partial) {
        const cr = std.fmt.bufPrint(&cr_buf, "bytes {d}-{d}/{d}", .{ range.start, range.end, st.size }) catch "";
        hdrs_buf[2] = .{ .name = "content-range", .value = cr };
        hdr_count = 3;
    }

    var stream_buf: [config.STREAM_BUF_SIZE]u8 = undefined;
    var body_writer = req.respondStreaming(&stream_buf, .{
        .content_length = chunk_len,
        .respond_options = .{
            .status = if (range.is_partial) .partial_content else .ok,
            .extra_headers = hdrs_buf[0..hdr_count],
        },
    }) catch return;

    var read_buf: [config.STREAM_BUF_SIZE]u8 = undefined;
    var pos: u64 = range.start;
    var remaining: u64 = chunk_len;
    while (remaining > 0) {
        const want: usize = @intCast(@min(remaining, read_buf.len));
        const n = file.readPositional(ctx.io, &.{read_buf[0..want]}, pos) catch break;
        if (n == 0) break;
        body_writer.writer.writeAll(read_buf[0..n]) catch break;
        pos += n;
        remaining -= n;
    }
    body_writer.end() catch {};
}

pub fn handleChunkWrite(ctx: *config.StorageContext, req: *http.Server.Request, query: []const u8) void {
    const enc_path = helpers.getQueryParam(query, "path") orelse {
        helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"missing_path\"}");
        return;
    };
    const rel_path = helpers.percentDecode(ctx.gpa, enc_path) catch {
        helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"bad_path\"}");
        return;
    };
    defer ctx.gpa.free(rel_path);

    const offset = std.fmt.parseInt(u64, helpers.getQueryParam(query, "offset") orelse "0", 10) catch 0;
    const total = std.fmt.parseInt(u64, helpers.getQueryParam(query, "total") orelse "0", 10) catch 0;
    const max_chunk = std.fmt.parseInt(u64, helpers.getQueryParam(query, "max") orelse "", 10) catch config.DEFAULT_MAX_CHUNK_BYTES;

    // Copy expected_sha BEFORE req.readerExpectContinue() because reading the body
    // can overwrite/invalidate the HTTP head buffer that `query` points into.
    var sha_buf: [64]u8 = undefined;
    var expected_sha: ?[]const u8 = null;
    if (helpers.getQueryParam(query, "sha256")) |raw_sha| {
        if (raw_sha.len > 0 and raw_sha.len <= sha_buf.len) {
            @memcpy(sha_buf[0..raw_sha.len], raw_sha);
            expected_sha = sha_buf[0..raw_sha.len];
        } else if (raw_sha.len > sha_buf.len) {
            helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_sha256\"}");
            return;
        }
    }

    var transfer_buf: [16 * 1024]u8 = undefined;
    const reader = req.readerExpectContinue(&transfer_buf) catch {
        helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"body_error\"}");
        return;
    };

    const res = chunks.writeChunkFromReader(ctx, rel_path, offset, total, max_chunk, expected_sha, reader) catch |err| {
        switch (err) {
            error.ChunkTooLarge => helpers.sendJson(req, .payload_too_large, "{\"ok\":false,\"error\":\"chunk_too_large\"}"),
            error.ExceedsTotalBytes => helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"exceeds_total\"}"),
            error.ChecksumMismatch => helpers.sendJson(req, .unprocessable_entity, "{\"ok\":false,\"error\":\"checksum_mismatch\"}"),
            error.InvalidPath => helpers.sendJson(req, .forbidden, "{\"ok\":false,\"error\":\"invalid_path\"}"),
            else => helpers.sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"write_failed\"}"),
        }
        return;
    };

    var resp_buf: [256]u8 = undefined;
    const resp = std.fmt.bufPrint(
        &resp_buf,
        "{{\"ok\":true,\"bytesWritten\":{d},\"sha256\":\"{s}\"}}",
        .{ res.bytes_written, res.sha256_hex },
    ) catch "{\"ok\":true}";
    helpers.sendJson(req, .ok, resp);
}

pub fn handleBlobWrite(ctx: *config.StorageContext, req: *http.Server.Request, query: []const u8) void {
    var ws_id_owned: ?[]u8 = null;
    defer if (ws_id_owned) |v| ctx.gpa.free(v);
    if (helpers.getQueryParam(query, "workspaceId")) |enc_ws| {
        ws_id_owned = helpers.percentDecode(ctx.gpa, enc_ws) catch null;
    }

    var file_name_owned: ?[]u8 = null;
    defer if (file_name_owned) |v| ctx.gpa.free(v);
    if (helpers.getQueryParam(query, "fileName")) |enc_fn| {
        file_name_owned = helpers.percentDecode(ctx.gpa, enc_fn) catch null;
    }

    var transfer_buf: [16 * 1024]u8 = undefined;
    const reader = req.readerExpectContinue(&transfer_buf) catch {
        helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"body_error\"}");
        return;
    };
    const meta = blobs.writeBlobFromReader(ctx, reader, ws_id_owned, file_name_owned) catch {
        helpers.sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"blob_write_failed\"}");
        return;
    };
    defer ctx.gpa.free(meta.disk_path);

    const resp = std.fmt.allocPrint(
        ctx.gpa,
        "{{\"ok\":true,\"diskPath\":\"{s}\",\"sizeBytes\":{d},\"sha256\":\"{s}\"}}",
        .{ meta.disk_path, meta.size_bytes, meta.sha256_hex },
    ) catch {
        helpers.sendJson(req, .ok, "{\"ok\":true}");
        return;
    };
    defer ctx.gpa.free(resp);
    helpers.sendJson(req, .ok, resp);
}
