const std = @import("std");
const Io = std.Io;
const Dir = Io.Dir;

pub const DEFAULT_MAX_CHUNK_BYTES: u64 = 20 * 1024 * 1024;
pub const STREAM_BUF_SIZE: usize = 64 * 1024;

pub const StorageContext = struct {
    io: Io,
    gpa: std.mem.Allocator,
    root_path: []const u8,
    max_workers: usize,
    sem: Io.Semaphore,

    pub fn init(
        io: Io,
        gpa: std.mem.Allocator,
        root_path: []const u8,
        max_workers: usize,
    ) StorageContext {
        const workers = if (max_workers == 0) 2 else max_workers;
        return .{
            .io = io,
            .gpa = gpa,
            .root_path = root_path,
            .max_workers = workers,
            .sem = .{ .permits = workers },
        };
    }

    pub fn acquireIo(self: *StorageContext) void {
        self.sem.waitUncancelable(self.io);
    }

    pub fn releaseIo(self: *StorageContext) void {
        self.sem.post(self.io);
    }

    pub fn ensureSubdirs(self: *StorageContext) !void {
        const subdirs = [_][]const u8{
            "workspaces",
            "blobs",
            "chunks",
            "avatars",
            "backups",
            "thumbs",
            "transcodes",
        };
        const cwd = Dir.cwd();
        try cwd.createDirPath(self.io, self.root_path);
        for (subdirs) |sub| {
            const full = try std.fs.path.join(self.gpa, &.{ self.root_path, sub });
            defer self.gpa.free(full);
            try cwd.createDirPath(self.io, full);
        }
    }
};
