const std = @import("std");
const common = @import("../common.zig");
const thumbs = @import("../thumbs/generator.zig");

pub const VideoResult = struct {
    ok: bool,
    cached: bool,
};

pub fn generateThumbnail(
    ctx: *common.MediaContext,
    source: []const u8,
    output: []const u8,
    size: u32,
) !thumbs.ThumbResult {
    return thumbs.generate(ctx, source, output, .video, size);
}

/// Transcodes incompatible videos (e.g. iPhone .mov HEVC/H.265/10-bit, .mkv, .avi)
/// into a universally browser-playable H.264 (yuv420p) + AAC MP4 with +faststart.
pub fn ensureWebPreview(
    ctx: *common.MediaContext,
    source: []const u8,
    output: []const u8,
) !VideoResult {
    if (common.fileHasBytes(ctx.io, output, 512)) {
        return .{ .ok = true, .cached = true };
    }
    if (!common.fileHasBytes(ctx.io, source, 1)) {
        return .{ .ok = false, .cached = false };
    }

    const is_leader = try ctx.acquireInFlight(output);
    if (!is_leader) {
        return .{
            .ok = common.fileHasBytes(ctx.io, output, 512),
            .cached = true,
        };
    }
    defer ctx.releaseInFlight(output);

    if (common.fileHasBytes(ctx.io, output, 512)) {
        return .{ .ok = true, .cached = true };
    }

    common.ensureParentDir(ctx.io, output);

    const tmp_path = try std.fmt.allocPrint(ctx.gpa, "{s}.tmp.mp4", .{output});
    defer ctx.gpa.free(tmp_path);

    ctx.acquireWorker();
    const ok = blk: {
        defer ctx.releaseWorker();
        // Transcode to H.264 8-bit yuv420p + AAC stereo with faststart for instant browser seeking.
        // Uses 2 threads max so modest company hardware stays responsive.
        const encoded = common.runCommand(ctx, &.{
            ctx.ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-threads",
            "2",
            "-i",
            source,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-vf",
            "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-profile:v",
            "main",
            "-level",
            "4.1",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            tmp_path,
        }, 180);

        if (encoded and common.fileHasBytes(ctx.io, tmp_path, 512)) break :blk true;

        // Fallback for videos without audio track or exotic stream maps
        break :blk common.runCommand(ctx, &.{
            ctx.ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-threads",
            "2",
            "-i",
            source,
            "-an",
            "-vf",
            "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-movflags",
            "+faststart",
            tmp_path,
        }, 180);
    };

    if (ok and common.fileHasBytes(ctx.io, tmp_path, 512)) {
        if (common.atomicReplace(ctx.io, tmp_path, output)) {
            return .{ .ok = true, .cached = false };
        }
    }

    common.deleteQuietly(ctx.io, tmp_path);
    return .{ .ok = false, .cached = false };
}
