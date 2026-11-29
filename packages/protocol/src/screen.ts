export type ScreenConnection = "usb" | "network";
export interface NativeTarget {
 connection?: ScreenConnection;
	url: string;
	fingerprint: string;
	viewUrl?: string;
 protocol?: number;
 audio?: boolean;
}
// Paired signaling approves either platform WebRTC tracks or the native encoded-media path.
export interface Signal {
 connection?: ScreenConnection;
	sessionId: string;
	type:
		| "native-feedback"
        | "native-offer"
		| "share-request"
		| "view-request"
		| "accept"
		| "offer"
		| "answer"
		| "ice"
		| "stop"
		| "reject";
	sdp?: { type: string; sdp: string };
	candidate?: unknown;
	feedback?: {keyframe?:boolean;congested?:boolean;decodeQueue?:number;lagMs?:number};
 transport?: "native-h264";
	target?: NativeTarget;
}
export interface Track {
	stop(): void;
	addEventListener?(name: string, handler: () => void): void;
}
export interface Stream {
	getTracks(): Track[];
	toURL?(): string;
}
export interface Peer {
	addTrack(track: Track, stream: Stream): unknown;
	createOffer(): Promise<unknown>;
	createAnswer(): Promise<unknown>;
	setLocalDescription(description: unknown): Promise<void>;
	setRemoteDescription(description: unknown): Promise<void>;
	addIceCandidate(candidate: unknown): Promise<void>;
	close(): void;
	localDescription: unknown;
	remoteDescription: unknown;
	connectionState: string;
	addEventListener(name: string, handler: (event: any) => void): void;
	getStats(): Promise<any>;
	getSenders?(): {
		getParameters(): any;
		setParameters(parameters: any): Promise<void>;
	}[];
}
export interface ScreenState {
 connection?: ScreenConnection;
	status:
		| "idle"
		| "waiting"
		| "incoming"
		| "connecting"
		| "sharing"
		| "viewing"
		| "error";
	peerId?: string;
	sessionId?: string;
	request?: "share" | "view";
	error?: string;
	stream?: Stream;
	nativeUrl?: string;
	stats?: {
		fps: number;
		bytes: number;
		codec: string;
		width: number;
		height: number;
		bitrate: number;
		limitation: string;
		encoder: string;
		encodeMs: number;
        queueAgeMs?:number;dropped?:number;feedbacks?:number;audio?:boolean;targetBitrate?:number;
	};
}
interface Session {
 connection?: ScreenConnection;
	native?: boolean;
	id: string;
	peerId: string;
	mode: "send" | "receive";
	accepted: boolean;
	pc?: Peer;
	stream?: Stream;
	ice: unknown[];
	pendingSdp?: unknown;
}
export class ScreenController {
	private session?: Session;
	private state: ScreenState = { status: "idle" };
	private statsTimer?: ReturnType<typeof setInterval>;
	private previousBytes = 0;
	private previousTime = 0;
	constructor(
		private options: {
			id: () => string;
            autoApprove?: (peerId: string) => boolean;
			makePeer: () => Peer;
			capture: () => Promise<Stream>;
			prepareVideoSender?: (pc: Peer) => void;
			nativeSender?: {
				start(
					target: NativeTarget,
					peerId: string,
					sessionId: string,
				): Promise<void>;
				stop(sessionId: string): Promise<void>;
                feedback?(sessionId:string,value:NonNullable<Signal["feedback"]>):Promise<void>;
			};
			nativeReceiver?: {
				prepare(peerId: string, sessionId: string): Promise<NativeTarget>;
				stop(sessionId: string): Promise<void>;
				isNativePeer(peerId: string): boolean;
			};
			send: (peerId: string, message: Signal) => Promise<unknown>;
			update: (state: ScreenState) => void;
		},
	) {}
	private pendingTimer?: ReturnType<typeof setTimeout>;
 private update(
		status: ScreenState["status"],
		extra: Partial<ScreenState> = {},
	) {
		this.state = {
			status,
			peerId: this.session?.peerId,
			sessionId: this.session?.id,
 connection: this.session?.connection,
			...extra,
		};
        if(this.pendingTimer)clearTimeout(this.pendingTimer);
        if(["waiting","connecting","incoming"].includes(status))this.pendingTimer=setTimeout(()=>void this.fail(new Error("Screen request timed out")),45000);
		this.options.update(this.state);
	}
	async share(peerId: string, connection?: ScreenConnection) {
		await this.begin(peerId, this.options.id(), "send", connection);
	}
	async view(peerId: string, connection?: ScreenConnection) {
		if (this.session) throw new Error("Stop the current screen session first");
		this.session = {
			id: this.options.id(),
			peerId,
			mode: "receive",
 connection,
			native: this.options.nativeReceiver?.isNativePeer(peerId),
			accepted: true,
			ice: [],
		};
		this.update("waiting");
		await this.send({
			type: "view-request",
			transport: this.session.native ? "native-h264" : undefined,
		});
	}
	private async begin(peerId: string, id: string, mode: "send" | "receive", connection?: ScreenConnection) {
		if (this.session) throw new Error("Stop the current screen session first");
		this.session = {
			id,
			peerId,
			mode,
 connection,
			native: !!this.options.nativeSender,
			accepted: false,
			ice: [],
		};
		this.update("waiting");
		try {
			if (this.session.native) {
				await this.send({ type: "share-request", transport: "native-h264" });
				return;
			}
			this.session.stream = await this.options.capture();
			for (const track of this.session.stream.getTracks())
				track.addEventListener?.("ended", () => void this.stop());
			await this.send({ type: "share-request" });
		} catch (e) {
			await this.fail(e);
		}
	}
	async accept() {
		const s = this.session;
		if (!s || this.state.status !== "incoming") return;
		try {
			if (s.native) {
				if (s.mode === "send") {
					this.update("connecting");
					await this.send({ type: "native-offer", transport: "native-h264" });
				} else await this.acceptNativeReceiver();
				return;
			}
			if (s.mode === "send") {
				s.stream = await this.options.capture();
				for (const track of s.stream.getTracks())
					track.addEventListener?.("ended", () => void this.stop());
				s.accepted = true;
				await this.offer();
			} else {
				s.accepted = true;
				this.update("connecting");
				await this.send({ type: "accept" });
			}
		} catch (e) {
			await this.fail(e);
		}
	}
	private async acceptNativeReceiver() {
		const s = this.session!;
		if (!this.options.nativeReceiver)
			throw new Error("Update the desktop app to receive direct screen video");
		const target = await this.options.nativeReceiver.prepare(s.peerId, s.id);
		if (this.session !== s) {
			await this.options.nativeReceiver.stop(s.id);
			return;
		}
		s.accepted = true;
		this.update("viewing", { nativeUrl: target.viewUrl });
		await this.send({
			type: "accept",
			transport: "native-h264",
			target: { ...(s.connection ? {connection:s.connection} : {}), url: target.url, fingerprint: target.fingerprint, ...(target.protocol ? {protocol:target.protocol,audio:target.audio===true} : {}) },
		});
	}
	async nativeStatus(value: {
		sessionId: string;
		error?: string;
		stopped?: boolean;
		stats?: ScreenState["stats"];
	}) {
		if (
			!this.session?.native ||
			this.session.mode !== "send" ||
			value.sessionId !== this.session.id
		)
			return;
		if (value.error) {
			await this.fail(new Error(value.error));
			return;
		}
		if (value.stopped) {
			await this.stop();
			return;
		}
		if (value.stats && this.state.status === "sharing") {
			this.state = { ...this.state, stats: value.stats };
			this.options.update(this.state);
		}
	}
	async feedback(value:NonNullable<Signal["feedback"]>) { const s=this.session;if(s?.native&&s.mode==="receive"&&s.accepted)await this.send({type:"native-feedback",feedback:value}); }
    async nativeError(reason: string) {
		if (this.session?.native) await this.fail(new Error(reason));
	}

    async peerRevoked(peerId:string){if(this.session?.peerId===peerId)await this.stop(undefined,false);}
	async reject() {
		await this.stop("reject");
	}
	private send(message: Omit<Signal, "sessionId">) {
		const s = this.session;
		if (!s) return Promise.resolve();
		return this.options.send(s.peerId, { ...message, sessionId: s.id, connection: s.connection });
	}
	private peer() {
		const s = this.session!;
		if (s.pc) return s.pc;
		const pc = this.options.makePeer();
		s.pc = pc;
		pc.addEventListener("icecandidate", (event) => {
			if (event.candidate && this.session === s)
				void this.send({
					type: "ice",
					candidate: event.candidate.toJSON?.() ?? event.candidate,
				}).catch((e) => void this.fail(e));
		});
		pc.addEventListener("track", (event) => {
			if (this.session === s && event.streams?.[0])
				this.update("viewing", { stream: event.streams[0] });
		});
		pc.addEventListener("connectionstatechange", () => {
			if (this.session !== s) return;
			if (pc.connectionState === "connected") {
				this.update(s.mode === "send" ? "sharing" : "viewing", {
					stream: this.state.stream,
				});
				this.startStats(pc);
			} else if (
				pc.connectionState === "failed" ||
				pc.connectionState === "closed"
			)
				void this.fail(new Error("Screen connection ended"));
		});
		return pc;
	}
	private description(pc: Peer): Signal["sdp"] {
		const d = pc.localDescription as { type: string; sdp: string };
		return { type: d.type, sdp: d.sdp };
	}
	private async offer() {
		const s = this.session!;
		const pc = this.peer();
		for (const track of s.stream!.getTracks()) pc.addTrack(track, s.stream!);
		this.options.prepareVideoSender?.(pc);
		await pc.setLocalDescription(await pc.createOffer());
		await this.configureSender(pc);
		this.update("connecting");
		await this.send({ type: "offer", sdp: this.description(pc) });
	}
	private async configureSender(pc: Peer) {
		for (const sender of pc.getSenders?.() ?? []) {
			try {
				const parameters = sender.getParameters();
				if (!parameters.encodings?.length) continue;
				parameters.degradationPreference = "maintain-resolution";
				for (const encoding of parameters.encodings) {
					encoding.maxBitrate = 12_000_000;
					encoding.maxFramerate = 30;
					encoding.scaleResolutionDownBy = 1;
				}
				await sender.setParameters(parameters);
			} catch {
				/* Older senders may not expose configurable encodings. */
			}
		}
	}
	private async flushIce() {
		const s = this.session!;
		if (!s.pc?.remoteDescription) return;
		for (const candidate of s.ice.splice(0))
			await s.pc.addIceCandidate(candidate);
	}
	async receive(peerId: string, message: Signal) {
		if (!message || typeof message.sessionId !== "string") return;
		try {
			let s = this.session;
			if (message.type === "share-request" || message.type === "view-request") {
				if (s) {
					await this.options.send(peerId, {
						sessionId: message.sessionId,
						type: "reject",
					});
					return;
				}
				s = {
					id: message.sessionId,
					peerId,
					mode: message.type === "view-request" ? "send" : "receive",
 connection: message.connection,
					accepted: false,
					ice: [],
				};
				s.native = message.transport === "native-h264";
				this.session = s;
				if (
					s.native &&
					!(s.mode === "send"
						? this.options.nativeSender
						: this.options.nativeReceiver)
				)
					throw new Error(
						"Direct screen streaming is not available on this device",
					);
				this.session = s;
				this.update("incoming", {
					request: s.mode === "send" ? "view" : "share",
				});
                if (this.options.autoApprove?.(peerId)) await this.accept();
				return;
			}
			if (!s || s.id !== message.sessionId || s.peerId !== peerId) return;
            if (s.connection && ["accept", "native-offer", "offer", "answer"].includes(message.type) && message.connection !== s.connection)
                throw new Error("Update Lyra on both devices to choose a screen connection");
            if(message.type==="native-feedback"&&s.native&&s.mode==="send"&&s.accepted){await this.options.nativeSender?.feedback?.(s.id,message.feedback??{});return;}
			if (message.type === "stop" || message.type === "reject") {
				await this.stop(undefined, false);
                this.update("idle",{error:message.type==="reject"?"Screen sharing was declined":"Screen sharing stopped on the other device"});
				return;
			}
			if (
				s.native &&
				message.type === "native-offer" &&
				s.mode === "receive" &&
				s.accepted
			) {
				await this.acceptNativeReceiver();
				return;
			}
			if (
				s.native &&
				message.type === "accept" &&
				s.mode === "send" &&
				!s.accepted
			) {
				if (!message.target || !this.options.nativeSender)
					throw new Error("Native stream target missing");
				s.accepted = true;
				this.update("connecting");
				void this.options.nativeSender.start({...message.target, ...(s.connection ? {connection:s.connection} : {})}, s.peerId, s.id).then(()=>{if(this.session===s)this.update("sharing");}).catch((error)=>{if(this.session===s)void this.fail(error);});
				return;
			}

			if (message.type === "ice") {
				if (s.ice.length >= 128) throw new Error("Too many media candidates");
				s.ice.push(message.candidate);
				await this.flushIce();
				return;
			}
			if (message.type === "accept" && s.mode === "send" && !s.accepted) {
				s.accepted = true;
				await this.offer();
				return;
			}
			if (message.type === "offer" && s.mode === "receive" && s.accepted) {
				const pc = this.peer();
				await pc.setRemoteDescription(message.sdp);
				await this.flushIce();
				await pc.setLocalDescription(await pc.createAnswer());
				await this.send({ type: "answer", sdp: this.description(pc) });
				return;
			}
			if (message.type === "answer" && s.mode === "send" && s.accepted) {
				await this.peer().setRemoteDescription(message.sdp);
				await this.flushIce();
				await this.configureSender(this.peer());
			}
		} catch (e) {
			if (this.session?.id === message.sessionId) await this.fail(e);
		}
	}
	async stop(type: "stop" | "reject" | undefined = "stop", notify = true) {
		const s = this.session;
		if (!s) {
			this.update("idle");
			return;
		}
		this.session = undefined;
		if (this.statsTimer) clearInterval(this.statsTimer);
		s.pc?.close();
		s.stream?.getTracks().forEach((t) => t.stop());
		try {
			if (s.native && s.mode === "receive") {
				// Queue the stop signal before closing the sender's upload socket.
				try {
					if (notify && type) await this.options.send(s.peerId, { sessionId: s.id, type });
				} finally { await this.options.nativeReceiver?.stop(s.id); }
			} else {
				// Local capture must stop immediately even if the peer is unreachable.
				if (s.native) await this.options.nativeSender?.stop(s.id);
				if (notify && type) await this.options.send(s.peerId, { sessionId: s.id, type });
			}
		} finally {
			if (!this.session) this.update("idle");
		}
	}
	private async fail(error: unknown) {
		const failing = this.session;
		await this.stop("stop").catch(() => {});
		if (this.session && this.session !== failing) return;
		this.update("error", {
			error: error instanceof Error ? error.message : String(error),
		});
	}
	private startStats(pc: Peer) {
		this.previousBytes = 0;
		this.previousTime = 0;
		if (this.statsTimer) clearInterval(this.statsTimer);
		this.statsTimer = setInterval(async () => {
			try {
				const report = await pc.getStats();
				let fps = 0,
					total = 0,
					codec = "",
					width = 0,
					height = 0,
					limitation = "",
					encoder = "",
					encodeMs = 0;
				report.forEach((r: any) => {
					if (
						(r.type === "outbound-rtp" || r.type === "inbound-rtp") &&
						(r.kind === "video" || r.mediaType === "video")
					) {
						fps = r.framesPerSecond ?? fps;
						width = r.frameWidth ?? width;
						height = r.frameHeight ?? height;
						limitation = r.qualityLimitationReason ?? limitation;
						encoder = r.encoderImplementation ?? encoder;
						encodeMs =
							r.framesEncoded > 0
								? (1000 * (r.totalEncodeTime ?? 0)) / r.framesEncoded
								: 0;
						total = r.bytesSent ?? r.bytesReceived ?? 0;
						const c = report.get?.(r.codecId);
						codec = c?.mimeType ?? codec;
					}
				});
				if (this.session?.pc === pc) {
					const time = Date.now();
					const bitrate =
						this.previousTime && total >= this.previousBytes
							? ((total - this.previousBytes) * 8) /
								((time - this.previousTime) / 1000)
							: 0;
					this.previousBytes = total;
					this.previousTime = time;
					this.state = {
						...this.state,
						stats: {
							fps,
							bytes: total,
							codec,
							width,
							height,
							bitrate,
							limitation,
							encoder,
							encodeMs,
						},
					};
					this.options.update(this.state);
				}
			} catch {}
		}, 1000);
	}
}
