import { test } from "node:test";
import assert from "node:assert/strict";
import {
	ScreenController,
	type Signal,
	type Peer,
	type ScreenState,
} from "./screen";
const id = "2cd7c956-6bb3-4983-bd7d-1653264db412";
test("incoming screen request requires explicit approval before a peer is created", async () => {
	let peers = 0;
	const sent: Signal[] = [];
	let state: ScreenState = { status: "idle" };
	const controller = new ScreenController({
		id: () => id,
		makePeer: () => {
			peers++;
			throw new Error("not expected");
		},
		capture: async () => {
			throw new Error("not expected");
		},
		send: async (_, m) => {
			sent.push(m);
		},
		update: (s) => {
			state = s;
		},
	});
	await controller.receive("trusted", { sessionId: id, type: "share-request" });
	assert.equal(state.status, "incoming");
	assert.equal(peers, 0);
	await controller.receive("other", {
		sessionId: id,
		type: "offer",
		sdp: { type: "offer", sdp: "unwanted" },
	});
	assert.equal(peers, 0);
	await controller.reject();
	assert.equal(sent.at(-1)?.type, "reject");
	assert.equal(state.status, "idle");
});
test("a requested view accepts only the selected peer and session", async () => {
	let peers = 0;
	let descriptions = 0;
	const pc = {
		addEventListener() {},
		async setRemoteDescription() {
			descriptions++;
		},
		async createAnswer() {
			return {};
		},
		async setLocalDescription() {},
		remoteDescription: {},
		localDescription: { type: "answer", sdp: "test" },
		close() {},
		async getStats() {
			return new Map();
		},
	} as unknown as Peer;
	const controller = new ScreenController({
		id: () => id,
		makePeer: () => {
			peers++;
			return pc;
		},
		capture: async () => {
			throw new Error("unexpected capture");
		},
		send: async () => {},
		update: () => {},
	});
	await controller.view("selected");
	await controller.receive("other", {
		sessionId: id,
		type: "offer",
		sdp: { type: "offer", sdp: "test" },
	});
	assert.equal(peers, 0);
	await controller.receive("selected", {
		sessionId: "wrong",
		type: "offer",
		sdp: { type: "offer", sdp: "test" },
	});
	assert.equal(peers, 0);
	await controller.receive("selected", {
		sessionId: id,
		type: "offer",
		sdp: { type: "offer", sdp: "test" },
	});
	assert.equal(descriptions, 1);
	await controller.stop();
});
test("session descriptions become plain data before crossing Electron IPC", async () => {
	class Description {
		get type() {
			return "answer";
		}
		get sdp() {
			return "v=0\r\n";
		}
	}
	const sent: Signal[] = [];
	const pc = {
		addEventListener() {},
		async setRemoteDescription() {},
		async createAnswer() {
			return {};
		},
		async setLocalDescription() {},
		remoteDescription: {},
		localDescription: new Description(),
		close() {},
	} as unknown as Peer;
	const c = new ScreenController({
		id: () => id,
		makePeer: () => pc,
		capture: async () => {
			throw new Error("unexpected");
		},
		send: async (_, m) => {
			sent.push(JSON.parse(JSON.stringify(m)));
		},
		update: () => {},
	});
	await c.view("selected");
	await c.receive("selected", {
		sessionId: id,
		type: "offer",
		sdp: { type: "offer", sdp: "test" },
	});
	assert.deepEqual(sent.find((m) => m.type === "answer")?.sdp, {
		type: "answer",
		sdp: "v=0\r\n",
	});
	await c.stop();
});

test("screen sender keeps native resolution and applies a bounded video bitrate", async () => {
	const parameters = {
		encodings: [{}] as Record<string, number>[],
		degradationPreference: "",
	};
	let applied = 0;
	let codecPrepared = false;
	const pc = {
		addEventListener() {},
		addTrack() {},
		getSenders() {
			return [
				{
					getParameters: () => parameters,
					async setParameters() {
						applied++;
					},
				},
			];
		},
		async createOffer() {
			assert.equal(
				codecPrepared,
				true,
				"codec preferences must precede the offer",
			);
			return { type: "offer", sdp: "screen" };
		},
		async setLocalDescription() {},
		localDescription: { type: "offer", sdp: "screen" },
		close() {},
	} as unknown as Peer;
	const controller = new ScreenController({
		id: () => id,
		makePeer: () => pc,
		prepareVideoSender: () => {
			codecPrepared = true;
		},
		capture: async () => ({ getTracks: () => [{ stop() {} }] }),
		send: async () => {},
		update: () => {},
	});
	await controller.share("trusted");
	await controller.receive("trusted", { sessionId: id, type: "accept" });
	assert.equal(applied, 1);
	assert.equal(parameters.degradationPreference, "maintain-resolution");
	assert.equal(parameters.encodings[0].scaleResolutionDownBy, 1);
	assert.equal(parameters.encodings[0].maxBitrate, 12_000_000);
	await controller.stop();
});

test("native Android sharing bypasses WebRTC and keeps the viewer capability local", async () => {
	let sender!: ScreenController, receiver!: ScreenController;
	let peers = 0,
		captures = 0;
	let started: any;
	let senderState: any, receiverState: any;
	let closed = 0;
	const base = {
		id: () => id,
		makePeer: () => {
			peers++;
			throw new Error("Unexpected WebRTC peer");
		},
		capture: async () => {
			captures++;
			throw new Error("Unexpected WebRTC capture");
		},
	};
	sender = new ScreenController({
		...base,
		nativeSender: {
			start: async (target) => {
				started = target;
			},
			stop: async () => {
				closed++;
			},
		},
		send: async (_, message) => receiver.receive("phone", message),
		update: (s) => {
			senderState = s;
		},
	});
	receiver = new ScreenController({
		...base,
		nativeReceiver: {
			prepare: async () => ({
				url: "https://desktop/screen-upload/upload",
				fingerprint: "pin",
				viewUrl: "https://127.0.0.1/screen-view/private",
			}),
			stop: async () => {
				closed++;
			},
			isNativePeer: () => true,
		},
		send: async (_, message) => sender.receive("desktop", message),
		update: (s) => {
			receiverState = s;
		},
	});
	await sender.share("desktop");
	assert.equal(receiverState.status, "incoming");
	assert.equal(started, undefined);
	await receiver.accept();
	assert.equal(senderState.status, "sharing");
	assert.equal(
		receiverState.nativeUrl,
		"https://127.0.0.1/screen-view/private",
	);
	assert.deepEqual(started, {
		url: "https://desktop/screen-upload/upload",
		fingerprint: "pin",
	});
	assert.equal(peers, 0);
	assert.equal(captures, 0);
	await sender.stop();
	assert.equal(senderState.status, "idle");
	assert.equal(receiverState.status, "idle");
	assert.equal(closed, 2);
});

test("desktop can request the native phone screen with explicit phone consent", async () => {
	let phone!: ScreenController, desktop!: ScreenController;
	let started = 0;
	let state: any;
	const base = {
		id: () => id,
		makePeer: () => {
			throw new Error("Unexpected RTC");
		},
		capture: async () => {
			throw new Error("Unexpected capture");
		},
	};
	phone = new ScreenController({
		...base,
		nativeSender: {
			start: async () => {
				started++;
			},
			stop: async () => {},
		},
		send: async (_, m) => desktop.receive("phone", m),
		update: (s) => {
			state = s;
		},
	});
	desktop = new ScreenController({
		...base,
		nativeReceiver: {
			prepare: async () => ({
				url: "https://desktop/video",
				fingerprint: "pin",
				viewUrl: "https://localhost/private",
			}),
			stop: async () => {},
			isNativePeer: () => true,
		},
		send: async (_, m) => phone.receive("desktop", m),
		update: () => {},
	});
	await desktop.view("phone");
	assert.equal(state.status, "incoming");
	assert.equal(started, 0);
	await phone.accept();
	assert.equal(started, 1);
	assert.equal(state.status, "sharing");
	await desktop.stop();
});

test("stopping a native session during capture approval does not turn idle into an error", async () => {
	let sender!: ScreenController, receiver!: ScreenController;
	let rejectStart!: (e: Error) => void;
	let state: any;
	const base = {
		id: () => id,
		makePeer: () => {
			throw new Error("Unexpected peer");
		},
		capture: async () => {
			throw new Error("Unexpected capture");
		},
	};
	sender = new ScreenController({
		...base,
		nativeSender: {
			start: () =>
				new Promise<void>((_, reject) => {
					rejectStart = reject;
				}),
			stop: async () => {
				rejectStart?.(new Error("Cancelled"));
			},
		},
		send: async (_, m) => receiver.receive("phone", m),
		update: (s) => {
			state = s;
		},
	});
	receiver = new ScreenController({
		...base,
		nativeReceiver: {
			prepare: async () => ({
				url: "https://desktop/video",
				fingerprint: "pin",
				viewUrl: "https://localhost/view",
			}),
			stop: async () => {},
			isNativePeer: () => true,
		},
		send: async (_, m) => sender.receive("desktop", m),
		update: () => {},
	});
	await sender.share("desktop");
	const accepting = receiver.accept();
	await new Promise((r) => setImmediate(r));
	await sender.stop();
	await accepting;
	assert.equal(state.status, "idle");
});

test("only an opted-in peer skips the incoming screen prompt", async () => {
	const sent: Signal[] = [];
	let state: ScreenState = { status: "idle" };
	const controller = new ScreenController({
		id: () => id,
		makePeer: () => {
			throw new Error("No peer before offer");
		},
		capture: async () => {
			throw new Error("Receiving must not capture");
		},
		autoApprove: (peer) => peer === "approved",
		send: async (_, message) => {
			sent.push(message);
		},
		update: (value) => {
			state = value;
		},
	});
	await controller.receive("ordinary", {
		sessionId: id,
		type: "share-request",
	});
	assert.equal(state.status, "incoming");
	assert.equal(sent.length, 0);
	await controller.reject();
	sent.length = 0;
	await controller.receive("approved", {
		sessionId: id,
		type: "share-request",
	});
	assert.equal(state.status, "connecting");
	assert.equal(sent[0]?.type, "accept");
	await controller.stop();
});

test("automatic approval of a view request still uses the platform capture path", async () => {
	let started = 0;
	const sent: Signal[] = [];
	const controller = new ScreenController({
		id: () => id,
		makePeer: () => {
			throw new Error("Unexpected WebRTC");
		},
		capture: async () => {
			throw new Error("Native capture only");
		},
		autoApprove: (peer) => peer === "approved",
		nativeSender: {
			start: async () => {
				started++;
			},
			stop: async () => {},
		},
		send: async (_, message) => {
			sent.push(message);
		},
		update: () => {},
	});
	await controller.receive("approved", {
		sessionId: id,
		type: "view-request",
		transport: "native-h264",
	});
	assert.equal(sent.at(-1)?.type, "native-offer");
	assert.equal(started, 0);
	await controller.receive("approved", {
		sessionId: id,
		type: "accept",
		target: {
			url: "https://127.0.0.1:1/screen-upload/test",
			fingerprint: "test",
		},
	});
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(started, 1);
	await controller.stop();
});

test("native feedback stays bound to the accepted peer and session", async () => {
 const feedback:unknown[]=[];
 const sender=new ScreenController({id:()=>"feedback-session",makePeer:()=>{throw Error("No WebRTC expected");},capture:async()=>{throw Error("No JS capture expected");},send:async()=>{},update:()=>{},nativeSender:{start:async()=>{},stop:async()=>{},feedback:async(id,value)=>{feedback.push({id,value});}}});
 await sender.share("receiver");
 await sender.receive("receiver",{sessionId:"feedback-session",type:"accept",target:{url:"https://127.0.0.1/upload",fingerprint:"pin"}});
 await sender.receive("intruder",{sessionId:"feedback-session",type:"native-feedback",feedback:{keyframe:true}});
 await sender.receive("receiver",{sessionId:"old-session",type:"native-feedback",feedback:{keyframe:true}});
 assert.equal(feedback.length,0);
 await sender.receive("receiver",{sessionId:"feedback-session",type:"native-feedback",feedback:{keyframe:true,congested:true}});
 assert.deepEqual(feedback,[{id:"feedback-session",value:{keyframe:true,congested:true}}]);
 await sender.stop();
});

for (const initiator of ["phone", "desktop"] as const) {
 for (const connection of ["usb", "network"] as const) {
  test(`${initiator} screen request preserves explicit ${connection} through consent and native capture`, async () => {
   let phone!: ScreenController;
   let desktop!: ScreenController;
   let captured: any;
   let incoming: any;
   const base = {id: () => id, makePeer: () => {throw Error("Unexpected WebRTC");}, capture: async () => {throw Error("Unexpected JS capture");}};
   phone = new ScreenController({...base,
    nativeSender: {start: async target => {captured = target;}, stop: async () => {}},
    send: async (_, message) => desktop.receive("phone", message),
    update: state => {if (state.status === "incoming") incoming = state;},
   });
   desktop = new ScreenController({...base,
    nativeReceiver: {isNativePeer: () => true, prepare: async () => ({url:"https://desktop/screen-upload/token",fingerprint:"pin",viewUrl:"https://desktop/screen-view/private"}), stop: async () => {}},
    send: async (_, message) => phone.receive("desktop", message),
    update: state => {if (state.status === "incoming") incoming = state;},
   });
   if (initiator === "phone") {await phone.share("desktop", connection); assert.equal(captured, undefined); await desktop.accept();}
   else {await desktop.view("phone", connection); assert.equal(captured, undefined); await phone.accept();}
   assert.equal(incoming.connection, connection);
   assert.equal(captured.connection, connection);
   assert.equal(captured.viewUrl, undefined);
   await phone.stop(); await desktop.stop();
  });
 }
}

test("an older peer cannot silently ignore an explicit USB selection", async () => {
 let captured = false;
 let state: any;
 const phone = new ScreenController({id: () => id, makePeer: () => {throw Error("No WebRTC");}, capture: async () => {throw Error("No JS capture");}, send: async () => {}, update: value => {state=value;}, nativeSender:{start:async()=>{captured=true;},stop:async()=>{}}});
 await phone.share("desktop", "usb");
 await phone.receive("desktop", {sessionId:id, type:"accept",transport:"native-h264",target:{url:"https://desktop/screen-upload/token",fingerprint:"pin"}});
 assert.equal(captured,false);
 assert.equal(state.status,"error");
 assert.match(state.error,/Update Lyra on both devices/);
 await phone.stop();
});

test("native receiver queues stop before closing the upload and late socket errors stay idle", async () => {
 let phone!: ScreenController, desktop!: ScreenController;
 let phoneState: ScreenState={status:"idle"};const order:string[]=[];
 const base={id:()=>id,makePeer:()=>{throw Error("No WebRTC expected")},capture:async()=>{throw Error("No JS capture expected")}};
 phone=new ScreenController({...base,nativeSender:{start:async()=>{},stop:async()=>{order.push("sender stopped")}},send:async(_,m)=>desktop.receive("phone",m),update:s=>{phoneState=s}});
 desktop=new ScreenController({...base,nativeReceiver:{isNativePeer:()=>true,prepare:async()=>({url:"https://desktop/screen-upload/token",fingerprint:"pin",viewUrl:"https://localhost/private"}),stop:async()=>{order.push("upload closed");await phone.nativeStatus({sessionId:id,error:"SocketException"})}},send:async(_,m)=>{if(m.type==="stop")order.push("stop queued");await phone.receive("desktop",m)},update:()=>{}});
 await desktop.view("phone");await phone.accept();await desktop.stop();
 assert.deepEqual(order,["stop queued","sender stopped","upload closed"]);
 assert.equal(phoneState.status,"idle");
});

test("native receiver still closes its upload if stop notification fails", async () => {
 let closed=false;
 const receiver=new ScreenController({id:()=>id,makePeer:()=>{throw Error("No WebRTC")},capture:async()=>{throw Error("No capture")},nativeReceiver:{isNativePeer:()=>true,prepare:async()=>({url:"https://desktop/screen-upload/token",fingerprint:"pin",viewUrl:"https://localhost/private"}),stop:async()=>{closed=true}},send:async(_,m)=>{if(m.type==="stop")throw Error("peer unreachable")},update:()=>{}});
 await receiver.view("phone");await assert.rejects(receiver.stop(),/peer unreachable/);assert.equal(closed,true);
});
