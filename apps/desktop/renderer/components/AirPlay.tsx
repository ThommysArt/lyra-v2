import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import {
	Select,
	SelectTrigger,
	SelectValue,
	SelectContent,
	SelectItem,
} from "./ui/select";

type Receiver = { name: string; ip: string; port: number; model: string };
type Stream = {
	device: string;
	device_ip: string;
	state: string;
	credential_kind?: string;
};
type Status = {
	state: string;
	error?: string;
	streams?: Stream[];
	devices?: Receiver[];
};
export type AirPlayRequest = {
	cmd: string;
	target?: string;
	port?: number;
	pin?: string;
};

export function AirPlay() {
	const [enabled, setEnabled] = useState(false);
	const [devices, setDevices] = useState<Receiver[]>([]);
	const [target, setTarget] = useState("");
	const [port, setPort] = useState("7000");
	const [credential, setCredential] = useState("");
	const [status, setStatus] = useState<Status>({ state: "idle" });
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		let mounted = true;
		void window.lyra.chromeInfo().then((info) => {
			if (mounted && info.platform === "linux") setEnabled(true);
		});
		return () => {
			mounted = false;
		};
	}, []);
	const pending = status.streams?.find((s) => s.state === "pin_required");
	async function run(value: AirPlayRequest) {
		setBusy(true);
		setError("");
		setEnabled(true);
		try {
			const result = await window.lyra.airplay(value);
			if (value.cmd === "discover") setDevices(result.devices ?? []);
			else setStatus(result);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}
	useEffect(() => {
		if (!enabled) return;
		let stopped = false,
			timer: ReturnType<typeof setTimeout>;
		const poll = async () => {
			try {
				const next = await window.lyra.airplay({ cmd: "status" });
				if (!stopped) setStatus(next);
				const found = await window.lyra.airplay({ cmd: "devices" });
				if (!stopped) setDevices(found.devices ?? []);
			} catch (e) {
				if (!stopped) setError(e instanceof Error ? e.message : String(e));
			}
			if (!stopped) timer = setTimeout(poll, 1500);
		};
		void poll();
		return () => {
			stopped = true;
			clearTimeout(timer);
		};
	}, [enabled]);
	return (
		<section className="send-area" aria-label="AirPlay screen sharing">
			<div className="selection-composer">
				<h2>Share screen with AirPlay</h2>
                <Button variant="outline" size="sm" onClick={async()=>{
                 try{await window.lyra.airplayReceiver({cmd:"start"});const url=new URL(location.href);url.searchParams.set("viewer","1");url.searchParams.set("airplay","1");const child=window.open(url.toString(),"lyra-airplay","width=440,height=760");if(!child)throw new Error("Could not open the AirPlay viewer");}
                 catch(e){setError(e instanceof Error?e.message:String(e));}
                }}>Receive AirPlay in viewer</Button>
				<p>
					Mirror this computer to a TV on the same network. Video only. Linux
					desktop.
				</p>
				<div className="actions">
					<Button
						variant="outline"
						size="sm"
						disabled={busy}
						onClick={() => void run({ cmd: "discover" })}
					>
						Find TVs
					</Button>
					{!devices.length && enabled && (
						<small>
							No TVs found yet. Check AirPlay is enabled, or enter the TV IP
							below.
						</small>
					)}
					{!!devices.length && (
						<Select
							value={devices.some((d) => d.ip === target) ? target : null}
							onValueChange={(value) => {
								const d = devices.find((d) => d.ip === value);
								if (d) {
									setTarget(d.ip);
									setPort(String(d.port));
								}
							}}
						>
							<SelectTrigger size="sm" aria-label="AirPlay receiver">
								<SelectValue placeholder="Choose a TV">
									{devices.find((d) => d.ip === target)?.name}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{devices.map((d) => (
									<SelectItem key={`${d.ip}:${d.port}`} value={d.ip}>
										{d.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					)}
				</div>
				<div className="actions">
					<Input
						aria-label="TV IP address"
						placeholder="TV IP address"
						value={target}
						onChange={(e) => setTarget(e.target.value)}
					/>
					<Input
						aria-label="AirPlay port"
						type="number"
						min={1}
						max={65535}
						value={port}
						onChange={(e) => setPort(e.target.value)}
						style={{ width: 100 }}
					/>
					<Button
						size="sm"
						disabled={busy || !target || !!status.streams?.length}
						onClick={() =>
							void run({ cmd: "connect", target, port: Number(port) })
						}
					>
						Share screen
					</Button>
				</div>
				{status.streams?.map((stream) => (
					<div className="selection-row" key={stream.device_ip}>
						<span>
							{stream.device || stream.device_ip} ·{" "}
							{stream.state === "streaming"
								? "Sharing your screen"
								: stream.state === "pin_required"
									? "Waiting for authentication"
									: "Connecting…"}
						</span>
						<Button
							variant="outline"
							size="sm"
							disabled={busy}
							onClick={() =>
								void run({ cmd: "disconnect", target: stream.device_ip })
							}
						>
							Stop
						</Button>
					</div>
				))}
				{pending && (
					<form
						className="actions"
						onSubmit={(e) => {
							e.preventDefault();
							void run({
								cmd: "connect",
								target: pending.device_ip,
								pin: credential,
							});
							setCredential("");
						}}
					>
						<Input
							autoComplete="off"
							aria-label={
								pending.credential_kind === "password"
									? "TV AirPlay password"
									: "Code shown on TV"
							}
							type="password"
							placeholder={
								pending.credential_kind === "password"
									? "TV AirPlay password"
									: "Code shown on TV"
							}
							value={credential}
							onChange={(e) => setCredential(e.target.value)}
						/>
						<Button size="sm" type="submit" disabled={busy || !credential}>
							Connect
						</Button>
					</form>
				)}
				{(error || status.error) && <p role="alert">{error || status.error}</p>}
			</div>
		</section>
	);
}
