const std = @import("std");
const config = @import("../core/config.zig");
const chunks = @import("../chunks/manager.zig");
const blobs = @import("../blobs/store.zig");
const lossless = @import("../compression/lossless.zig");
const helpers = @import("helpers.zig");
const stream_handlers = @import("stream_handlers.zig");

const http = std.http;

const UploadIdPayload = struct { uploadId: []const u8 };
const TruncatePayload = struct { path: []const u8, size: u64 };
const PathPayload = struct { path: []const u8 };
const FinalizePayload = struct {
    path: []const u8,
    workspaceId: ?[]const u8 = null,
    fileName: ?[]const u8 = null,
};
const WorkspaceIdPayload = struct { workspaceId: []const u8 };
const CompressPayload = struct { source: []const u8, output: []const u8, level: u8 = 6 };
const DecompressPayload = struct { source: []const u8, output: []const u8 };

pub fn dispatch(ctx: *config.StorageContext, req: *http.Server.Request) void {
    const split = helpers.splitTarget(req.head.target);
    const path = split.path;
    const query = split.query;
    const method = req.head.method;

    if (method == .GET and std.mem.eql(u8, path, "/health")) {
        var buf: [256]u8 = undefined;
        const body = std.fmt.bufPrint(
            &buf,
            "{{\"status\":\"ok\",\"engine\":\"lizzart_storage_zig\",\"version\":\"0.1.0\",\"workers\":{d}}}",
            .{ctx.max_workers},
        ) catch "{\"status\":\"ok\"}";
        helpers.sendJson(req, .ok, body);
        return;
    }

    if ((method == .GET or method == .HEAD) and std.mem.eql(u8, path, "/blobs/read")) {
        stream_handlers.handleBlobRead(ctx, req, query);
        return;
    }

    if (method == .PUT and std.mem.eql(u8, path, "/chunks/write")) {
        stream_handlers.handleChunkWrite(ctx, req, query);
        return;
    }

    if (method == .POST and std.mem.eql(u8, path, "/blobs/write")) {
        stream_handlers.handleBlobWrite(ctx, req, query);
        return;
    }

    if (method != .POST) {
        helpers.sendJson(req, .method_not_allowed, "{\"ok\":false,\"error\":\"method_not_allowed\"}");
        return;
    }

    if (std.mem.eql(u8, path, "/storage/ensure")) {
        ctx.ensureSubdirs() catch {
            helpers.sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"mkdir_failed\"}");
            return;
        };
        helpers.sendJson(req, .ok, "{\"ok\":true}");
        return;
    }

    const raw = helpers.readJsonBody(req, ctx.gpa, 64 * 1024) catch {
        helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_body\"}");
        return;
    };
    defer ctx.gpa.free(raw);

    if (std.mem.eql(u8, path, "/chunks/create")) {
        const parsed = std.json.parseFromSlice(UploadIdPayload, ctx.gpa, raw, .{ .ignore_unknown_fields = true }) catch {
            helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const rel = chunks.createPartFile(ctx, parsed.value.uploadId) catch {
            helpers.sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"create_failed\"}");
            return;
        };
        defer ctx.gpa.free(rel);
        const resp = std.fmt.allocPrint(ctx.gpa, "{{\"ok\":true,\"tempPath\":\"{s}\"}}", .{rel}) catch {
            helpers.sendJson(req, .ok, "{\"ok\":true}");
            return;
        };
        defer ctx.gpa.free(resp);
        helpers.sendJson(req, .ok, resp);
        return;
    }

    if (std.mem.eql(u8, path, "/chunks/truncate")) {
        const parsed = std.json.parseFromSlice(TruncatePayload, ctx.gpa, raw, .{ .ignore_unknown_fields = true }) catch {
            helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        chunks.truncatePartFile(ctx, parsed.value.path, parsed.value.size) catch {
            helpers.sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"truncate_failed\"}");
            return;
        };
        helpers.sendJson(req, .ok, "{\"ok\":true}");
        return;
    }

    if (std.mem.eql(u8, path, "/workspaces/ensure")) {
        const parsed = std.json.parseFromSlice(WorkspaceIdPayload, ctx.gpa, raw, .{ .ignore_unknown_fields = true }) catch {
            helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const rel = blobs.ensureWorkspaceDir(ctx, parsed.value.workspaceId) catch |err| {
            const status: http.Status = if (err == error.InvalidPath) .bad_request else .internal_server_error;
            helpers.sendJson(req, status, "{\"ok\":false,\"error\":\"workspace_dir_failed\"}");
            return;
        };
        defer ctx.gpa.free(rel);
        const resp = std.fmt.allocPrint(ctx.gpa, "{{\"ok\":true,\"relPath\":\"{s}\"}}", .{rel}) catch {
            helpers.sendJson(req, .ok, "{\"ok\":true}");
            return;
        };
        defer ctx.gpa.free(resp);
        helpers.sendJson(req, .ok, resp);
        return;
    }

    if (std.mem.eql(u8, path, "/chunks/finalize")) {
        const parsed = std.json.parseFromSlice(FinalizePayload, ctx.gpa, raw, .{ .ignore_unknown_fields = true }) catch {
            helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const meta = blobs.finalizePartToBlob(
            ctx,
            parsed.value.path,
            parsed.value.workspaceId,
            parsed.value.fileName,
        ) catch {
            helpers.sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"finalize_failed\"}");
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
        return;
    }

    if (std.mem.eql(u8, path, "/chunks/remove")) {
        const parsed = std.json.parseFromSlice(PathPayload, ctx.gpa, raw, .{ .ignore_unknown_fields = true }) catch {
            helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        chunks.removePartFile(ctx, parsed.value.path);
        helpers.sendJson(req, .ok, "{\"ok\":true}");
        return;
    }

    if (std.mem.eql(u8, path, "/blobs/stat")) {
        const parsed = std.json.parseFromSlice(PathPayload, ctx.gpa, raw, .{ .ignore_unknown_fields = true }) catch {
            helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const sz = blobs.statBlob(ctx, parsed.value.path) catch {
            helpers.sendJson(req, .not_found, "{\"ok\":false,\"error\":\"not_found\"}");
            return;
        };
        var buf: [128]u8 = undefined;
        const resp = std.fmt.bufPrint(&buf, "{{\"ok\":true,\"sizeBytes\":{d}}}", .{sz}) catch "{\"ok\":true}";
        helpers.sendJson(req, .ok, resp);
        return;
    }

    if (std.mem.eql(u8, path, "/blobs/delete")) {
        const parsed = std.json.parseFromSlice(PathPayload, ctx.gpa, raw, .{ .ignore_unknown_fields = true }) catch {
            helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const deleted = blobs.deleteBlob(ctx, parsed.value.path);
        helpers.sendJson(req, .ok, if (deleted) "{\"ok\":true,\"deleted\":true}" else "{\"ok\":true,\"deleted\":false}");
        return;
    }

    if (std.mem.eql(u8, path, "/compress/gzip")) {
        const parsed = std.json.parseFromSlice(CompressPayload, ctx.gpa, raw, .{ .ignore_unknown_fields = true }) catch {
            helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const res = lossless.compressFileGzip(ctx, parsed.value.source, parsed.value.output, parsed.value.level) catch {
            helpers.sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"compress_failed\"}");
            return;
        };
        var buf: [256]u8 = undefined;
        const resp = std.fmt.bufPrint(
            &buf,
            "{{\"ok\":true,\"inputBytes\":{d},\"outputBytes\":{d},\"sha256\":\"{s}\"}}",
            .{ res.input_bytes, res.output_bytes, res.sha256_hex },
        ) catch "{\"ok\":true}";
        helpers.sendJson(req, .ok, resp);
        return;
    }

    if (std.mem.eql(u8, path, "/compress/gunzip")) {
        const parsed = std.json.parseFromSlice(DecompressPayload, ctx.gpa, raw, .{ .ignore_unknown_fields = true }) catch {
            helpers.sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const res = lossless.decompressFileGzip(ctx, parsed.value.source, parsed.value.output) catch {
            helpers.sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"decompress_failed\"}");
            return;
        };
        var buf: [256]u8 = undefined;
        const resp = std.fmt.bufPrint(
            &buf,
            "{{\"ok\":true,\"inputBytes\":{d},\"outputBytes\":{d},\"sha256\":\"{s}\"}}",
            .{ res.input_bytes, res.output_bytes, res.sha256_hex },
        ) catch "{\"ok\":true}";
        helpers.sendJson(req, .ok, resp);
        return;
    }

    helpers.sendJson(req, .not_found, "{\"ok\":false,\"error\":\"not_found\"}");
}
