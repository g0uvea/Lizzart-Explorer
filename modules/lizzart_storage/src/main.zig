const std = @import("std");
const storage = @import("lizzart_storage");
const config = storage.config;
const router = storage.router;

const Io = std.Io;
const http = std.http;

const ConnArgs = struct {
    ctx: *config.StorageContext,
    stream: Io.net.Stream,
};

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
        router.dispatch(args.ctx, &req);
        if (!keep_alive) break;
    }
}

pub fn main(init: std.process.Init) !void {
    const io = init.io;
    const gpa = init.gpa;
    const env = init.environ_map;

    const host = env.get("STORAGE_HOST") orelse "127.0.0.1";
    const port_str = env.get("STORAGE_PORT") orelse "3003";
    const port = std.fmt.parseInt(u16, port_str, 10) catch 3003;
    const workers_str = env.get("STORAGE_WORKERS") orelse "4";
    const max_workers = std.fmt.parseInt(usize, workers_str, 10) catch 4;
    const root_path = env.get("STORAGE_ROOT") orelse "./storage";

    var ctx = config.StorageContext.init(io, gpa, root_path, max_workers);
    try ctx.ensureSubdirs();

    const address = try Io.net.IpAddress.parse(host, port);
    var listener = try address.listen(io, .{ .reuse_address = true });
    defer listener.deinit(io);

    std.debug.print(
        "[Lizzart Storage Zig] Escutando em http://{s}:{d} (root={s}, workers={d})\n",
        .{ host, port, root_path, ctx.max_workers },
    );

    while (true) {
        const stream = listener.accept(io) catch |err| {
            std.debug.print("[Lizzart Storage Zig] Erro ao aceitar conexão: {s}\n", .{@errorName(err)});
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
