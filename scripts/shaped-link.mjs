import net from "node:net";
import { performance } from "node:perf_hooks";
// TLS stays end-to-end. This bounds each direction's queue and schedules bytes
// at a link rate after a fixed propagation delay, without delaying every packet serially.
export async function shapedLink(
	target,
	{ rttMs = 20, mibPerSecond = 25 } = {},
) {
	const url = new URL(target);
	const sockets = new Set();
 const forwarded=[0,0];
	const departure = [0, 0]; // One bandwidth budget per direction, shared by every TCP connection.
	const server = net.createServer((client) => {
		const upstream = net.connect(Number(url.port), url.hostname);
		sockets.add(client);
		sockets.add(upstream);
		function relay(source, destination, direction) {
			let queue = [],
				bytes = 0,
				timer,
				blocked = false;
			const pump = () => {
				clearTimeout(timer);
				if (!queue.length || blocked || destination.destroyed) return;
				const wait = queue[0].at - performance.now();
				if (wait > 0) {
					timer = setTimeout(pump, wait);
					return;
				}
				const item = queue.shift();
				bytes -= item.data.length;
    forwarded[direction]+=item.data.length;
				if (!destination.write(item.data)) {
					blocked = true;
					destination.once("drain", () => {
						blocked = false;
						pump();
					});
				}
				if (bytes < 128 * 1024) source.resume();
				if (!blocked) pump();
			};
			source.on("data", (data) => {
				departure[direction] =
					Math.max(performance.now() + rttMs / 2, departure[direction]) +
					(data.length / (mibPerSecond * 1048576)) * 1000;
				queue.push({ data, at: departure[direction] });
				bytes += data.length;
				if (bytes >= 256 * 1024) source.pause();
				pump();
			});
			source.on("end", () => {
				const finish = () => {
					if (!queue.length) destination.end();
					else setTimeout(finish, 10);
				};
				finish();
			});
			source.on("close", () => {
				clearTimeout(timer);
				queue = [];
				destination.destroy();
				sockets.delete(source);
			});
		}
		client.on("error", () => upstream.destroy());
		upstream.on("error", () => client.destroy());
		relay(client, upstream, 0);
		relay(upstream, client, 1);
	});
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	return {
        get bytes(){return [...forwarded];},
        disconnect: () => {for (const socket of sockets) socket.destroy();},
		address: `https://127.0.0.1:${server.address().port}`,
		close: async () => {
			for (const socket of sockets) socket.destroy();
			await new Promise((resolve) => server.close(resolve));
		},
	};
}
