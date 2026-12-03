const std = @import("std");
const common = @import("../common.zig");

pub const AudioResult = struct {
    ok: bool,
    cached: bool,
};

/// Transcodes uncommon audio formats into browser-compatible AAC (.m4a) with +faststart.
pub fn ensureWebAudio(
    ctx: *common.MediaContext,
    source: []const u8,
    output: []const u8,
) !AudioResult {
    if (common.fileHasBytes(ctx.io, output, 256)) {
        return .{ .ok = true, .cached = true };
    }
    if (!common.fileHasBytes(ctx.io, source, 1)) {
        return .{ .ok = false, .cached = false };
    }

    const is_leader = try ctx.acquireInFlight(output);
    if (!is_leader) {
        return .{
            .ok = common.fileHasBytes(ctx.io, output, 256),
            .cached = true,
        };
    }
    defer ctx.releaseInFlight(output);

    if (common.fileHasBytes(ctx.io, output, 256)) {
        return .{ .ok = true, .cached = true };
    }

    common.ensureParentDir(ctx.io, output);

    const tmp_path = try std.fmt.allocPrint(ctx.gpa, "{s}.tmp.m4a", .{output});
    defer ctx.gpa.free(tmp_path);

    ctx.acquireWorker();
    const ok = blk: {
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
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
            tmp_path,
        }, 60);
    };

    if (ok and common.fileHasBytes(ctx.io, tmp_path, 256)) {
        if (common.atomicReplace(ctx.io, tmp_path, output)) {
            return .{ .ok = true, .cached = false };
        }
    }

    common.deleteQuietly(ctx.io, tmp_path);
    return .{ .ok = false, .cached = false };
}

/// Runs ffprobe and returns raw JSON metadata (caller owns returned slice).
pub fn probeMedia(ctx: *common.MediaContext, source: []const u8) ?[]u8 {
    if (!common.fileHasBytes(ctx.io, source, 1)) return null;
    ctx.acquireWorker();
    defer ctx.releaseWorker();
    return common.runCommandStdout(ctx, &.{
        ctx.ffprobe_bin,
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        source,
    }, 10);
}
