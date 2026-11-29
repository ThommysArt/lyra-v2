import { useEffect, useRef } from "react";
export function NativeVideo({
	url,
	onFeedback,
	paused,
	fit,
	onSize,
	onError,
	onEnded,
	inferDimensions = false,
}: {
	url: string;
	onFeedback?: (value: {
		keyframe?: boolean;
		congested?: boolean;
		decodeQueue?: number;
		lagMs?: number;
	}) => void;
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
		let scheduled: VideoFrame | undefined;
		let animation = 0;
		let audio: AudioContext | undefined;
		let audioUntil = 0;
		let clock: { pts: number; at: number } | undefined;
		let feedbackAt = 0;
		let jitterMs = 0;
		let dropped = 0;
		const feedback = (congested: boolean, keyframe = false, lagMs = 0) => {
			if (performance.now() - feedbackAt < 750) return;
			feedbackAt = performance.now();
			onFeedback?.({
				congested,
				keyframe,
				decodeQueue: decoder?.decodeQueueSize ?? 0,
				lagMs,
			});
			const node = canvas.current;
			if (node) {
				node.dataset.droppedFrames = String(dropped);
				node.dataset.decodeQueue = String(decoder?.decodeQueueSize ?? 0);
				node.dataset.relativeLagMs = String(Math.round(lagMs));
			}
		};
		const paint = () => {
			animation = 0;
			// Keep the next frame until its presentation time. Replacing it on
			// every decoder output starves video when the audio allowance is
			// longer than one frame interval.
			if (
				newest &&
				clock &&
				performance.now() >= clock.at + (newest.timestamp - clock.pts) / 1000
			) {
				scheduled?.close();
				scheduled = newest;
				newest = undefined;
				dropped++;
			}
			const frame = scheduled;
			if (
				frame &&
				clock &&
				performance.now() < clock.at + (frame.timestamp - clock.pts) / 1000
			) {
				animation = requestAnimationFrame(paint);
				return;
			}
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
				scheduled = newest;
				newest = undefined;
				if (scheduled) animation = requestAnimationFrame(paint);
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
					if (newest) {
						newest.close();
						dropped++;
					}

					if (!scheduled) scheduled = frame;
					else newest = frame;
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
					const data = pending.slice(24, 24 + length);
					pending = pending.slice(24 + length);
					if (flags & 256) {
						if (
							!pause.current &&
							length % 4 === 0 &&
							h.getUint32(16) === 48000 &&
							h.getUint32(20) === 2
						) {
							audio ??= new AudioContext({ sampleRate: 48000 });
							void audio.resume();
							clock ??= { pts: timestamp, at: performance.now() + jitterMs };
							const samples = length / 4;
							if (canvas.current)
								canvas.current.dataset.audioPackets = String(
									Number(canvas.current.dataset.audioPackets || 0) + 1,
								);
							const audioBuffer = audio.createBuffer(2, samples, 48000);
							const view = new DataView(
								data.buffer,
								data.byteOffset,
								data.length,
							);
							for (let channel = 0; channel < 2; channel++) {
								const out = audioBuffer.getChannelData(channel);
								for (let i = 0; i < samples; i++) {
									out[i] = view.getInt16(i * 4 + channel * 2, true) / 32768;
									if (
										canvas.current &&
										Math.abs(out[i]) >
											Number(canvas.current.dataset.audioPeak || 0)
									)
										canvas.current.dataset.audioPeak = String(Math.abs(out[i]));
								}
							}
							const due =
								audio.currentTime +
								(clock.at +
									(timestamp - clock.pts) / 1000 -
									performance.now()) /
									1000;
							if (
								due >= audio.currentTime - 0.12 &&
								audioUntil < audio.currentTime + 0.2
							) {
								const source = audio.createBufferSource();
								source.buffer = audioBuffer;
								source.connect(audio.destination);
								const at = Math.max(audio.currentTime, due);
								source.start(at);
								if (canvas.current)
									canvas.current.dataset.audioScheduled = String(
										Number(canvas.current.dataset.audioScheduled || 0) + 1,
									);
								audioUntil = at + audioBuffer.duration;
							}
						}
						continue;
					}
					const width = h.getUint32(16),
						height = h.getUint32(20);

					if (!width || !height || width > 8192 || height > 8192)
						throw new Error("Invalid native frame dimensions");
					if (flags & 2) {
						jitterMs = flags & 512 ? 40 : 0;
						clock = undefined;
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
							...(inferDimensions
								? {}
								: { codedWidth: width, codedHeight: height }),
							optimizeForLatency: true,
							hardwareAcceleration: "prefer-hardware",
						};
						const supported = await VideoDecoder.isConfigSupported(config);
						if (!supported.supported) {
							config = {
								codec,
								...(inferDimensions
									? {}
									: { codedWidth: width, codedHeight: height }),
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
					if (flags & 2) clock = undefined;
					clock ??= { pts: timestamp, at: performance.now() + jitterMs };
					const lagMs =
						performance.now() - (clock.at + (timestamp - clock.pts) / 1000);
					if (lagMs < -200)
						clock = { pts: timestamp, at: performance.now() + jitterMs };
					if (lagMs > 160 || decoder.decodeQueueSize > 8) {
						waiting = true;
						newest?.close();
						scheduled?.close();
						scheduled = undefined;
						newest = undefined;
						dropped++;
						feedback(true, true, lagMs);
						clock = { pts: timestamp, at: performance.now() + jitterMs };
					} else feedback(false, false, Math.max(0, lagMs));
					// Yield a short burst to the native decoder without a 100 ms read stall.
					if (decoder.decodeQueueSize >= 4)
						await new Promise((resolve) => setTimeout(resolve, 0));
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
			void audio?.close();
			cancelAnimationFrame(animation);
			newest?.close();
			scheduled?.close();
			scheduled = undefined;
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
