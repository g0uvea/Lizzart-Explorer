const std = @import("std");
const lizzart = @import("lizzart_media");
const common = lizzart.common;
const images = lizzart.images;
const video = lizzart.video;
const audio = lizzart.audio;
const thumbs = lizzart.thumbs;

const Io = std.Io;
const http = std.http;

const ThumbPayload = struct {
    source: []const u8,
    output: []const u8,
    kind: []const u8 = "image",
    size: u32 = 400,
};

const WebPreviewPayload = struct {
    source: []const u8,
    output: []const u8,
};

const AvatarPayload = struct {
    source: []const u8,
    output_webp: []const u8,
    output_jpg: []const u8,
};

const ProbePayload = struct {
    source: []const u8,
};

const ConnArgs = struct {
    ctx: *common.MediaContext,
    stream: Io.net.Stream,
};

fn sendJson(req: *http.Server.Request, status: http.Status, body: []const u8) void {
    req.respond(body, .{
        .status = status,
        .extra_headers = &.{
            .{ .name = "content-type", .value = "application/json; charset=utf-8" },
        },
    }) catch {};
}

fn readRequestBody(req: *http.Server.Request, gpa: std.mem.Allocator, max_bytes: usize) ![]u8 {
    var transfer_buf: [8192]u8 = undefined;
    const body_reader = try req.readerExpectContinue(&transfer_buf);
    return body_reader.allocRemaining(gpa, .limited(max_bytes));
}

fn handleRequest(ctx: *common.MediaContext, req: *http.Server.Request) void {
    const target = req.head.target;
    const method = req.head.method;

    if (method == .GET and std.mem.eql(u8, target, "/health")) {
        var buf: [256]u8 = undefined;
        const body = std.fmt.bufPrint(
            &buf,
            "{{\"status\":\"ok\",\"engine\":\"lizzart_media_zig\",\"version\":\"0.1.0\",\"workers\":{d}}}",
            .{ctx.max_workers},
        ) catch "{\"status\":\"ok\"}";
        sendJson(req, .ok, body);
        return;
    }

    if (method != .POST) {
        sendJson(req, .method_not_allowed, "{\"ok\":false,\"error\":\"method_not_allowed\"}");
        return;
    }

    const raw_body = readRequestBody(req, ctx.gpa, 64 * 1024) catch {
        sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_body\"}");
        return;
    };
    defer ctx.gpa.free(raw_body);

    if (std.mem.eql(u8, target, "/thumb")) {
        const parsed = std.json.parseFromSlice(ThumbPayload, ctx.gpa, raw_body, .{
            .ignore_unknown_fields = true,
        }) catch {
            sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const p = parsed.value;

        const kind = thumbs.ThumbKind.fromString(p.kind);
        const res = thumbs.generate(ctx, p.source, p.output, kind, p.size) catch {
            sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"thumb_failed\"}");
            return;
        };
        if (!res.ok) {
            sendJson(req, .unprocessable_entity, "{\"ok\":false,\"error\":\"thumb_failed\"}");
            return;
        }
        const resp = std.fmt.allocPrint(
            ctx.gpa,
            "{{\"ok\":true,\"cached\":{s},\"format\":\"{s}\"}}",
            .{ if (res.cached) "true" else "false", if (res.is_webp) "webp" else "jpg" },
        ) catch {
            sendJson(req, .ok, "{\"ok\":true}");
            return;
        };
        defer ctx.gpa.free(resp);
        sendJson(req, .ok, resp);
        return;
    }

    if (std.mem.eql(u8, target, "/video/web-preview")) {
        const parsed = std.json.parseFromSlice(WebPreviewPayload, ctx.gpa, raw_body, .{
            .ignore_unknown_fields = true,
        }) catch {
            sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const p = parsed.value;

        const res = video.ensureWebPreview(ctx, p.source, p.output) catch {
            sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"transcode_failed\"}");
            return;
        };
        if (!res.ok) {
            sendJson(req, .unprocessable_entity, "{\"ok\":false,\"error\":\"transcode_failed\"}");
            return;
        }
        const resp = std.fmt.allocPrint(
            ctx.gpa,
            "{{\"ok\":true,\"cached\":{s}}}",
            .{if (res.cached) "true" else "false"},
        ) catch {
            sendJson(req, .ok, "{\"ok\":true}");
            return;
        };
        defer ctx.gpa.free(resp);
        sendJson(req, .ok, resp);
        return;
    }

    if (std.mem.eql(u8, target, "/image/web-preview")) {
        const parsed = std.json.parseFromSlice(WebPreviewPayload, ctx.gpa, raw_body, .{
            .ignore_unknown_fields = true,
        }) catch {
            sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const p = parsed.value;

        const res = images.ensureWebPreview(ctx, p.source, p.output) catch {
            sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"image_preview_failed\"}");
            return;
        };
        if (!res.ok) {
            sendJson(req, .unprocessable_entity, "{\"ok\":false,\"error\":\"image_preview_failed\"}");
            return;
        }
        const resp = std.fmt.allocPrint(
            ctx.gpa,
            "{{\"ok\":true,\"cached\":{s}}}",
            .{if (res.cached) "true" else "false"},
        ) catch {
            sendJson(req, .ok, "{\"ok\":true}");
            return;
        };
        defer ctx.gpa.free(resp);
        sendJson(req, .ok, resp);
        return;
    }

    if (std.mem.eql(u8, target, "/image/avatar")) {
        const parsed = std.json.parseFromSlice(AvatarPayload, ctx.gpa, raw_body, .{
            .ignore_unknown_fields = true,
        }) catch {
            sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const p = parsed.value;

        const res = images.optimizeAvatar(ctx, p.source, p.output_webp, p.output_jpg) catch {
            sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"avatar_failed\"}");
            return;
        };
        if (!res.ok) {
            sendJson(req, .unprocessable_entity, "{\"ok\":false,\"error\":\"avatar_failed\"}");
            return;
        }
        const resp = if (res.is_webp)
            "{\"ok\":true,\"format\":\"webp\"}"
        else
            "{\"ok\":true,\"format\":\"jpg\"}";
        sendJson(req, .ok, resp);
        return;
    }

    if (std.mem.eql(u8, target, "/audio/web-preview")) {
        const parsed = std.json.parseFromSlice(WebPreviewPayload, ctx.gpa, raw_body, .{
            .ignore_unknown_fields = true,
        }) catch {
            sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();
        const p = parsed.value;

        const res = audio.ensureWebAudio(ctx, p.source, p.output) catch {
            sendJson(req, .internal_server_error, "{\"ok\":false,\"error\":\"audio_failed\"}");
            return;
        };
        if (!res.ok) {
            sendJson(req, .unprocessable_entity, "{\"ok\":false,\"error\":\"audio_failed\"}");
            return;
        }
        const resp = std.fmt.allocPrint(
            ctx.gpa,
            "{{\"ok\":true,\"cached\":{s}}}",
            .{if (res.cached) "true" else "false"},
        ) catch {
            sendJson(req, .ok, "{\"ok\":true}");
            return;
        };
        defer ctx.gpa.free(resp);
        sendJson(req, .ok, resp);
        return;
    }

    if (std.mem.eql(u8, target, "/media/probe")) {
        const parsed = std.json.parseFromSlice(ProbePayload, ctx.gpa, raw_body, .{
            .ignore_unknown_fields = true,
        }) catch {
            sendJson(req, .bad_request, "{\"ok\":false,\"error\":\"invalid_json\"}");
            return;
        };
        defer parsed.deinit();

        const probe_json = audio.probeMedia(ctx, parsed.value.source) orelse {
            sendJson(req, .unprocessable_entity, "{\"ok\":false,\"error\":\"probe_failed\"}");
            return;
        };
        defer ctx.gpa.free(probe_json);
        sendJson(req, .ok, probe_json);
        return;
    }

    sendJson(req, .not_found, "{\"ok\":false,\"error\":\"not_found\"}");
}

fn serveConnection(args: ConnArgs) void {
    defer args.stream.close(args.ctx.io);

    var read_buf: [16 * 1024]u8 = undefined;
    var write_buf: [16 * 1024]u8 = undefined;
    var stream_reader = args.stream.reader(args.ctx.io, &read_buf);
    var stream_writer = args.stream.writer(args.ctx.io, &write_buf);

    var server = http.Server.init(&stream_reader.interface, &stream_writer.interface);
    while (true) {
        var req = server.receiveHead() catch break;
        const keep_alive = req.head.keep_alive;
        handleRequest(args.ctx, &req);
        if (!keep_alive) break;
    }
}

pub fn main(init: std.process.Init) !void {
    const io = init.io;
    const gpa = init.gpa;
    const env = init.environ_map;

    const host = env.get("MEDIA_HOST") orelse "127.0.0.1";
    const port_str = env.get("MEDIA_PORT") orelse "3002";
    const port = std.fmt.parseInt(u16, port_str, 10) catch 3002;
    const workers_str = env.get("MEDIA_WORKERS") orelse "2";
    const max_workers = std.fmt.parseInt(usize, workers_str, 10) catch 2;

    const ffmpeg_bin = common.detectBinary(
        io,
        env.get("FFMPEG_BIN"),
        &.{ "/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg" },
        "ffmpeg",
    );
    const ffprobe_bin = common.detectBinary(
        io,
        env.get("FFPROBE_BIN"),
        &.{ "/usr/bin/ffprobe", "/usr/local/bin/ffprobe" },
        "ffprobe",
    );
    const heif_convert_bin = common.detectBinary(
        io,
        env.get("HEIF_CONVERT_BIN"),
        &.{ "/usr/bin/heif-convert", "/usr/local/bin/heif-convert" },
        "heif-convert",
    );

    var ctx = common.MediaContext.init(io, gpa, ffmpeg_bin, ffprobe_bin, heif_convert_bin, max_workers);

    const address = try Io.net.IpAddress.parse(host, port);
    var listener = try address.listen(io, .{ .reuse_address = true });
    defer listener.deinit(io);

    std.debug.print(
        "[Lizzart Media Zig] Escutando em http://{s}:{d} (workers={d}, ffmpeg={s}, heif-convert={s})\n",
        .{ host, port, ctx.max_workers, ffmpeg_bin, heif_convert_bin },
    );

    while (true) {
        const stream = listener.accept(io) catch |err| {
            std.debug.print("[Lizzart Media Zig] Erro ao aceitar conexão: {s}\n", .{@errorName(err)});
            continue;
        };
        const thread = std.Thread.spawn(.{}, serveConnection, .{ConnArgs{
            .ctx = &ctx,
            .stream = stream,
        }}) catch {
            stream.close(io);
            continue;
        };
        thread.detach();
    }
}
