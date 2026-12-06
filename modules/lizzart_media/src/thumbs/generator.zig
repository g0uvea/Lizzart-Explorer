const std = @import("std");
const common = @import("../common.zig");

pub const ThumbKind = enum {
    image,
    gif,
    video,

    pub fn fromString(s: []const u8) ThumbKind {
        if (std.mem.eql(u8, s, "video")) return .video;
        if (std.mem.eql(u8, s, "gif")) return .gif;
        return .image;
    }
};

pub const ThumbResult = struct {
    ok: bool,
    cached: bool,
    is_webp: bool,
};

fn buildCrispFilter(buf: []u8, size: u32) ![]const u8 {
    const clamped = std.math.clamp(size, 96, 1024);
    // Lanczos + accurate rounding + full chroma interpolation + mild micro-contrast sharpen:
    // yields compact files (~10-25 KB in WebP q82) without the soft/blurry downscale look.
    return std.fmt.bufPrint(
        buf,
        "scale={d}:{d}:force_original_aspect_ratio=increase:flags=lanczos+accurate_rnd+full_chroma_int,crop={d}:{d},unsharp=3:3:0.45:3:3:0.0",
        .{ clamped, clamped, clamped, clamped },
    );
}

fn encodeWebpThumb(
    ctx: *common.MediaContext,
    source: []const u8,
    tmp_path: []const u8,
    vf: []const u8,
    kind: ThumbKind,
    seek_sec: ?[]const u8,
) bool {
    if (kind == .video) {
        const ss = seek_sec orelse "00:00:01.000";
        return common.runCommand(ctx, &.{
            ctx.ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-threads",
            "1",
            "-ss",
            ss,
            "-i",
            source,
            "-an",
            "-sn",
            "-dn",
            "-frames:v",
            "1",
            "-vf",
            vf,
            "-c:v",
            "libwebp",
            "-quality",
            "82",
            "-compression_level",
            "5",
            "-preset",
            "photo",
            tmp_path,
        }, 25);
    }

    return common.runCommand(ctx, &.{
        ctx.ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "1",
        "-i",
        source,
        "-frames:v",
        "1",
        "-vf",
        vf,
        "-c:v",
        "libwebp",
        "-quality",
        "82",
        "-compression_level",
        "5",
        "-preset",
        "photo",
        tmp_path,
    }, 25);
}

fn encodeJpegThumb(
    ctx: *common.MediaContext,
    source: []const u8,
    tmp_path: []const u8,
    vf: []const u8,
    kind: ThumbKind,
    seek_sec: ?[]const u8,
) bool {
    if (kind == .video) {
        const ss = seek_sec orelse "00:00:01.000";
        return common.runCommand(ctx, &.{
            ctx.ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-threads",
            "1",
            "-ss",
            ss,
            "-i",
            source,
            "-an",
            "-sn",
            "-dn",
            "-frames:v",
            "1",
            "-vf",
            vf,
            "-q:v",
            "3",
            tmp_path,
        }, 25);
    }

    return common.runCommand(ctx, &.{
        ctx.ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "1",
        "-i",
        source,
        "-frames:v",
        "1",
        "-vf",
        vf,
        "-q:v",
        "3",
        tmp_path,
    }, 25);
}

/// Generates a compact, perceptually sharp square thumbnail (prefers WebP q82 with Lanczos + unsharp).
pub fn generate(
    ctx: *common.MediaContext,
    source: []const u8,
    output: []const u8,
    kind: ThumbKind,
    size: u32,
) !ThumbResult {
    const wants_webp = std.mem.endsWith(u8, output, ".webp");
    if (common.fileHasBytes(ctx.io, output, 64)) {
        return .{ .ok = true, .cached = true, .is_webp = wants_webp };
    }
    if (!common.fileHasBytes(ctx.io, source, 1)) {
        return .{ .ok = false, .cached = false, .is_webp = wants_webp };
    }

    const is_leader = try ctx.acquireInFlight(output);
    if (!is_leader) {
        return .{
            .ok = common.fileHasBytes(ctx.io, output, 64),
            .cached = true,
            .is_webp = wants_webp,
        };
    }
    defer ctx.releaseInFlight(output);

    if (common.fileHasBytes(ctx.io, output, 64)) {
        return .{ .ok = true, .cached = true, .is_webp = wants_webp };
    }

    common.ensureParentDir(ctx.io, output);

    var vf_buf: [220]u8 = undefined;
    const vf = buildCrispFilter(&vf_buf, size) catch {
        return .{ .ok = false, .cached = false, .is_webp = wants_webp };
    };

    const tmp_path = try std.fmt.allocPrint(
        ctx.gpa,
        "{s}.tmp.{s}",
        .{ output, if (wants_webp) "webp" else "jpg" },
    );
    defer ctx.gpa.free(tmp_path);

    const heif_tmp = try std.fmt.allocPrint(ctx.gpa, "{s}.heif.jpg", .{output});
    defer {
        common.deleteQuietly(ctx.io, heif_tmp);
        ctx.gpa.free(heif_tmp);
    }

    ctx.acquireWorker();
    const ok = blk: {
        defer ctx.releaseWorker();

        if (kind == .video) {
            if (wants_webp) {
                if (encodeWebpThumb(ctx, source, tmp_path, vf, .video, "00:00:01.000") and
                    common.fileHasBytes(ctx.io, tmp_path, 64)) break :blk true;
                break :blk encodeWebpThumb(ctx, source, tmp_path, vf, .video, "00:00:00.000");
            }
            if (encodeJpegThumb(ctx, source, tmp_path, vf, .video, "00:00:01.000") and
                common.fileHasBytes(ctx.io, tmp_path, 64)) break :blk true;
            break :blk encodeJpegThumb(ctx, source, tmp_path, vf, .video, "00:00:00.000");
        }

        // HEIC/HEIF: decode first with libheif (`heif-convert`) since Debian Bookworm FFmpeg cannot decode tiled HEIC
        if (common.isHeifPath(source)) {
            if (common.decodeHeifToJpeg(ctx, source, heif_tmp, "90", 25)) {
                const encoded = if (wants_webp)
                    encodeWebpThumb(ctx, heif_tmp, tmp_path, vf, kind, null)
                else
                    encodeJpegThumb(ctx, heif_tmp, tmp_path, vf, kind, null);
                if (encoded and common.fileHasBytes(ctx.io, tmp_path, 64)) break :blk true;
            }
        }

        // Standard FFmpeg path
        const direct_ok = if (wants_webp)
            encodeWebpThumb(ctx, source, tmp_path, vf, kind, null)
        else
            encodeJpegThumb(ctx, source, tmp_path, vf, kind, null);
        if (direct_ok and common.fileHasBytes(ctx.io, tmp_path, 64)) break :blk true;

        // Fallback for extensionless HEIC/HEIF blobs where FFmpeg failed
        if (!common.isHeifPath(source) and common.decodeHeifToJpeg(ctx, source, heif_tmp, "90", 25)) {
            break :blk if (wants_webp)
                encodeWebpThumb(ctx, heif_tmp, tmp_path, vf, kind, null)
            else
                encodeJpegThumb(ctx, heif_tmp, tmp_path, vf, kind, null);
        }

        break :blk false;
    };

    if (ok and common.fileHasBytes(ctx.io, tmp_path, 64)) {
        if (common.atomicReplace(ctx.io, tmp_path, output)) {
            return .{ .ok = true, .cached = false, .is_webp = wants_webp };
        }
    }

    common.deleteQuietly(ctx.io, tmp_path);
    return .{ .ok = false, .cached = false, .is_webp = wants_webp };
}
