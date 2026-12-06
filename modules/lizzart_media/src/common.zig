const std = @import("std");
const Io = std.Io;
const Dir = Io.Dir;

pub const MediaContext = struct {
    io: Io,
    gpa: std.mem.Allocator,
    ffmpeg_bin: []const u8,
    ffprobe_bin: []const u8,
    heif_convert_bin: []const u8,
    max_workers: usize,
    sem: Io.Semaphore,
    inflight_mutex: Io.Mutex = .init,
    inflight_cond: Io.Condition = .init,
    inflight: std.StringHashMapUnmanaged(void) = .empty,

    pub fn init(
        io: Io,
        gpa: std.mem.Allocator,
        ffmpeg_bin: []const u8,
        ffprobe_bin: []const u8,
        heif_convert_bin: []const u8,
        max_workers: usize,
    ) MediaContext {
        const workers = if (max_workers == 0) 1 else max_workers;
        return .{
            .io = io,
            .gpa = gpa,
            .ffmpeg_bin = ffmpeg_bin,
            .ffprobe_bin = ffprobe_bin,
            .heif_convert_bin = heif_convert_bin,
            .max_workers = workers,
            .sem = .{ .permits = workers },
        };
    }

    /// Acquires an exclusive in-flight slot for `key`.
    /// Returns `true` if this caller is the leader and must perform the work
    /// (and call `releaseInFlight(key)` when done).
    /// Returns `false` if another worker was already producing `key` and has now finished.
    pub fn acquireInFlight(self: *MediaContext, key: []const u8) !bool {
        self.inflight_mutex.lockUncancelable(self.io);
        defer self.inflight_mutex.unlock(self.io);

        if (self.inflight.contains(key)) {
            while (self.inflight.contains(key)) {
                self.inflight_cond.waitUncancelable(self.io, &self.inflight_mutex);
            }
            return false;
        }

        const owned_key = try self.gpa.dupe(u8, key);
        errdefer self.gpa.free(owned_key);
        try self.inflight.put(self.gpa, owned_key, {});
        return true;
    }

    pub fn releaseInFlight(self: *MediaContext, key: []const u8) void {
        self.inflight_mutex.lockUncancelable(self.io);
        if (self.inflight.fetchRemove(key)) |kv| {
            self.gpa.free(kv.key);
        }
        self.inflight_cond.broadcast(self.io);
        self.inflight_mutex.unlock(self.io);
    }

    pub fn acquireWorker(self: *MediaContext) void {
        self.sem.waitUncancelable(self.io);
    }

    pub fn releaseWorker(self: *MediaContext) void {
        self.sem.post(self.io);
    }
};

pub fn fileHasBytes(io: Io, path: []const u8, min_bytes: u64) bool {
    const st = Dir.cwd().statFile(io, path, .{}) catch return false;
    return st.size >= min_bytes;
}

pub fn ensureParentDir(io: Io, file_path: []const u8) void {
    if (std.fs.path.dirname(file_path)) |parent| {
        if (parent.len > 0) {
            Dir.cwd().createDirPath(io, parent) catch {};
        }
    }
}

pub fn deleteQuietly(io: Io, path: []const u8) void {
    Dir.cwd().deleteFile(io, path) catch {};
}

pub fn atomicReplace(io: Io, tmp_path: []const u8, final_path: []const u8) bool {
    Dir.rename(Dir.cwd(), tmp_path, Dir.cwd(), final_path, io) catch {
        // On Windows rename may fail if target exists; remove target then retry.
        deleteQuietly(io, final_path);
        Dir.rename(Dir.cwd(), tmp_path, Dir.cwd(), final_path, io) catch return false;
    };
    return true;
}

pub fn runCommand(
    ctx: *MediaContext,
    argv: []const []const u8,
    timeout_secs: i64,
) bool {
    const res = std.process.run(ctx.gpa, ctx.io, .{
        .argv = argv,
        .stdout_limit = .limited(64 * 1024),
        .stderr_limit = .limited(256 * 1024),
        .timeout = if (timeout_secs > 0)
            .{ .duration = .{ .raw = .fromSeconds(timeout_secs), .clock = .awake } }
        else
            .none,
    }) catch return false;
    defer ctx.gpa.free(res.stdout);
    defer ctx.gpa.free(res.stderr);
    return res.term.success();
}

pub fn runCommandStdout(
    ctx: *MediaContext,
    argv: []const []const u8,
    timeout_secs: i64,
) ?[]u8 {
    const res = std.process.run(ctx.gpa, ctx.io, .{
        .argv = argv,
        .stdout_limit = .limited(512 * 1024),
        .stderr_limit = .limited(64 * 1024),
        .timeout = if (timeout_secs > 0)
            .{ .duration = .{ .raw = .fromSeconds(timeout_secs), .clock = .awake } }
        else
            .none,
    }) catch return null;
    defer ctx.gpa.free(res.stderr);
    if (!res.term.success()) {
        ctx.gpa.free(res.stdout);
        return null;
    }
    return res.stdout;
}

pub fn detectBinary(io: Io, env_override: ?[]const u8, candidates: []const []const u8, fallback: []const u8) []const u8 {
    if (env_override) |val| {
        if (val.len > 0) return val;
    }
    for (candidates) |cand| {
        Dir.cwd().access(io, cand, .{}) catch continue;
        return cand;
    }
    return fallback;
}

pub fn isHeifPath(path: []const u8) bool {
    if (path.len < 5) return false;
    const ext = path[path.len - 5 ..];
    return std.ascii.eqlIgnoreCase(ext, ".heic") or std.ascii.eqlIgnoreCase(ext, ".heif");
}

/// Decodes a HEIC/HEIF file into a JPEG via `heif-convert` (libheif).
/// Handles both single-image outputs (`out_jpg`) and multi-image outputs (`<stem>-1.jpg`).
pub fn decodeHeifToJpeg(
    ctx: *MediaContext,
    source: []const u8,
    out_jpg: []const u8,
    quality: []const u8,
    timeout_secs: i64,
) bool {
    const ok = runCommand(ctx, &.{
        ctx.heif_convert_bin,
        "-q",
        quality,
        source,
        out_jpg,
    }, timeout_secs);
    if (ok and fileHasBytes(ctx.io, out_jpg, 64)) {
        return true;
    }

    if (std.mem.endsWith(u8, out_jpg, ".jpg")) {
        const stem = out_jpg[0 .. out_jpg.len - 4];
        const first_img = std.fmt.allocPrint(ctx.gpa, "{s}-1.jpg", .{stem}) catch return false;
        defer ctx.gpa.free(first_img);

        if (fileHasBytes(ctx.io, first_img, 64)) {
            const moved = atomicReplace(ctx.io, first_img, out_jpg);
            var idx: usize = 2;
            while (idx <= 6) : (idx += 1) {
                const extra = std.fmt.allocPrint(ctx.gpa, "{s}-{d}.jpg", .{ stem, idx }) catch break;
                defer ctx.gpa.free(extra);
                deleteQuietly(ctx.io, extra);
            }
            return moved;
        }
    }

    deleteQuietly(ctx.io, out_jpg);
    return false;
}
