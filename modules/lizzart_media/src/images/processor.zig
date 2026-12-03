const std = @import("std");
const common = @import("../common.zig");
const thumbs = @import("../thumbs/generator.zig");

pub const AvatarResult = struct {
    ok: bool,
    is_webp: bool,
};

pub fn generateThumbnail(
    ctx: *common.MediaContext,
    source: []const u8,
    output: []const u8,
    size: u32,
) !thumbs.ThumbResult {
    return thumbs.generate(ctx, source, output, .image, size);
}

/// Optimizes an uploaded avatar to 160x160 WebP (with JPEG fallback).
pub fn optimizeAvatar(
    ctx: *common.MediaContext,
    source: []const u8,
    output_webp: []const u8,
    output_jpg: []const u8,
) !AvatarResult {
    if (!common.fileHasBytes(ctx.io, source, 1)) {
        return .{ .ok = false, .is_webp = false };
    }

    const is_leader = try ctx.acquireInFlight(output_webp);
    if (!is_leader) {
        if (common.fileHasBytes(ctx.io, output_webp, 64)) return .{ .ok = true, .is_webp = true };
        if (common.fileHasBytes(ctx.io, output_jpg, 64)) return .{ .ok = true, .is_webp = false };
        return .{ .ok = false, .is_webp = false };
    }
    defer ctx.releaseInFlight(output_webp);

    common.ensureParentDir(ctx.io, output_webp);
    const vf = "scale=160:160:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=160:160";

    const tmp_webp = try std.fmt.allocPrint(ctx.gpa, "{s}.tmp.webp", .{output_webp});
    defer ctx.gpa.free(tmp_webp);

    ctx.acquireWorker();
    const ok_webp = blk: {
        defer ctx.releaseWorker();
        break :blk common.runCommand(ctx, &.{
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
            "78",
            "-compression_level",
            "4",
            tmp_webp,
        }, 20);
    };

    if (ok_webp and common.fileHasBytes(ctx.io, tmp_webp, 64)) {
        if (common.atomicReplace(ctx.io, tmp_webp, output_webp)) {
            if (!std.mem.eql(u8, output_webp, source)) {
                common.deleteQuietly(ctx.io, source);
            }
            return .{ .ok = true, .is_webp = true };
        }
    }
    common.deleteQuietly(ctx.io, tmp_webp);

    const tmp_jpg = try std.fmt.allocPrint(ctx.gpa, "{s}.tmp.jpg", .{output_jpg});
    defer ctx.gpa.free(tmp_jpg);

    ctx.acquireWorker();
    const ok_jpg = blk: {
        defer ctx.releaseWorker();
        break :blk common.runCommand(ctx, &.{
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
            "5",
            tmp_jpg,
        }, 20);
    };

    if (ok_jpg and common.fileHasBytes(ctx.io, tmp_jpg, 64)) {
        if (common.atomicReplace(ctx.io, tmp_jpg, output_jpg)) {
            if (!std.mem.eql(u8, output_jpg, source)) {
                common.deleteQuietly(ctx.io, source);
            }
            return .{ .ok = true, .is_webp = false };
        }
    }
    common.deleteQuietly(ctx.io, tmp_jpg);
    return .{ .ok = false, .is_webp = false };
}
