import { useEffect, useRef } from "react";
export function NativeVideo({
	url,
	paused,
	fit,
	onSize,
	onError,
	onEnded,
    inferDimensions = false,
}: {
	url: string;
    inferDimensions?: boolean;
	paused: boolean;
	fit: boolean;
	onSize: (width: number, height: number) => void;
	onError: (error: string) => void;
	onEnded?: () => void;
}) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const pause = useRef(paused);
	pause.current = paused;
	useEffect(() => {
		const abort = new AbortController();
		let decoder: VideoDecoder | undefined;
		let config: VideoDecoderConfig | undefined;
		let headers = new Uint8Array();
		let waiting = true;
		let previous = "";
		let newest: VideoFrame | undefined;
		let animation = 0;
		const paint = () => {
			animation = 0;
			const frame = newest;
			newest = undefined;
			if (!frame) return;
			try {
				const node = canvas.current;
				if (!node || pause.current) return;
				const dims = `${frame.displayWidth}x${frame.displayHeight}`;
				if (dims !== previous) {
					previous = dims;
					node.width = frame.displayWidth;
					node.height = frame.displayHeight;
					onSize(node.width, node.height);
				}
				node
					.getContext("2d", { alpha: false, desynchronized: true })!
					.drawImage(frame, 0, 0, node.width, node.height);
				node.dataset.presentedTimestamp = String(frame.timestamp);
				node.dataset.presentedFrames = String(
					Number(node.dataset.presentedFrames || 0) + 1,
				);
			} finally {
				frame.close();
			}
		};
		const run = async () => {
			if (!("VideoDecoder" in window))
				throw new Error("This desktop does not support native H.264 decoding");
			decoder = new VideoDecoder({
				output: (frame) => {
					const node = canvas.current;
					if (node)
						node.dataset.decodedFrames = String(
							Number(node.dataset.decodedFrames || 0) + 1,
						);
					if (!node || pause.current) {
						frame.close();
						return;
					}
					newest?.close();
					newest = frame;
					if (!animation) animation = requestAnimationFrame(paint);
				},
				error: (e) => onError(`H.264 decoder: ${e.message}`),
			});
			const response = await fetch(url, {
				signal: abort.signal,
				cache: "no-store",
			});
			if (!response.ok || !response.body)
				throw new Error(`Native screen stream failed (${response.status})`);
			const reader = response.body.getReader();
			let pending = new Uint8Array();
			while (!abort.signal.aborted) {
				const { done, value } = await reader.read();
				if (done) break;
				const buffer = new Uint8Array(pending.length + value.length);
				buffer.set(pending);
				buffer.set(value, pending.length);
				pending = buffer;
				while (pending.length >= 24) {
					const h = new DataView(pending.buffer, pending.byteOffset, 24);
					const length = h.getUint32(0);
					if (length > 4 * 1024 * 1024)
						throw new Error("Invalid native video packet");
					if (pending.length < 24 + length) break;
					const timestamp = Number(h.getBigUint64(4));
					const flags = h.getUint32(12);
					const width = h.getUint32(16),
						height = h.getUint32(20);
					const data = pending.slice(24, 24 + length);
					pending = pending.slice(24 + length);
					if (!width || !height || width > 8192 || height > 8192)
						throw new Error("Invalid native frame dimensions");
					if (flags & 2) {
						if (
							config?.codedWidth === width &&
							config?.codedHeight === height &&
							headers.length === data.length &&
							headers.every((b, i) => b === data[i])
						)
							continue;
						headers = data;
						let codec = "avc1.42E01F";
						for (let i = 0; i + 7 < data.length; i++) {
							const start =
								data[i] === 0 &&
								data[i + 1] === 0 &&
								(data[i + 2] === 1
									? 3
									: data[i + 2] === 0 && data[i + 3] === 1
										? 4
										: 0);
							if (start && (data[i + start] & 31) === 7) {
								codec =
									"avc1." +
									Array.from(data.slice(i + start + 1, i + start + 4))
										.map((b) => b.toString(16).padStart(2, "0"))
										.join("");
								break;
							}
						}
						config = {
							codec,
							...(inferDimensions ? {} : {codedWidth: width, codedHeight: height}),
							optimizeForLatency: true,
							hardwareAcceleration: "prefer-hardware",
						};
						const supported = await VideoDecoder.isConfigSupported(config);
						if (!supported.supported) {
							config = {
								codec,
								...(inferDimensions ? {} : {codedWidth: width, codedHeight: height}),
								optimizeForLatency: true,
							};
						}
						decoder.reset();
						decoder.configure(config);
						waiting = true;
						continue;
					}
					const key = !!(flags & 1);
					if (!config) continue;
					// Network reads often contain several frames. Let the native decoder
					// drain that burst instead of discarding every GOP at two frames.
					if (decoder.decodeQueueSize >= 4) {
						await new Promise<void>((resolve) => {
							const done = () => {
								clearTimeout(timer);
								decoder?.removeEventListener("dequeue", done);
								resolve();
							};
							const timer = setTimeout(done, 100);
							decoder!.addEventListener("dequeue", done, { once: true });
						});
						if (abort.signal.aborted) return;
					}
					if (decoder.decodeQueueSize > 12) waiting = true;
					if (waiting && !key) continue;
					if (waiting) {
						decoder.reset();
						decoder.configure(config);
						waiting = false;
					}
					const bytes = key
						? new Uint8Array(headers.length + data.length)
						: data;
					if (key) {
						bytes.set(headers);
						bytes.set(data, headers.length);
					}
					decoder.decode(
						new EncodedVideoChunk({
							type: key ? "key" : "delta",
							timestamp,
							data: bytes,
						}),
					);
				}
				if (pending.length > 4 * 1024 * 1024 + 24)
					throw new Error("Native stream buffer limit exceeded");
			}
			if (!abort.signal.aborted) {
				if (onEnded) onEnded();
				else throw new Error("Phone screen stream ended");
			}
		};
		void run().catch((e) => {
			if (!abort.signal.aborted) onError(String(e.message || e));
		});
		return () => {
			abort.abort();
			cancelAnimationFrame(animation);
			newest?.close();
			newest = undefined;
			if (decoder?.state !== "closed") decoder?.close();
		};
	}, [url]);
	return (
		<canvas
			ref={canvas}
			style={{ objectFit: fit ? "contain" : "cover" }}
			aria-label="Phone screen"
		/>
	);
}
