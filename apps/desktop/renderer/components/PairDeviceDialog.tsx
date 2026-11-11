import { useState } from "react";
import type { Command, Snapshot } from "@lyra-v2/protocol";
import { Button } from "./ui/button";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogDescription,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { PairingQr } from "./PairingQr";

export function PairDeviceDialog({
	open,
	onOpenChange,
	snapshot,
	command,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	snapshot?: Snapshot;
	command: (command: Command) => Promise<unknown>;
}) {
	const [invite, setInvite] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [copied, setCopied] = useState(false);
	const nearby = (snapshot?.nearby ?? []).filter(
		(d) => !snapshot?.peers.some((p) => p.device.id === d.id),
	);
	async function request(value: Command) {
		setBusy(true);
		setError("");
		try {
			await command(value);
			setInvite("");
			onOpenChange(false);
		} catch (e) {
			setError(
				`${e instanceof Error ? e.message : String(e)}. Check that both devices are running Lyra and the invite contains a reachable local address.`,
			);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Dialog
			open={open}
			onOpenChange={(value) => {
				onOpenChange(value);
				setError("");
				setCopied(false);
			}}
		>
			<DialogContent className="pair-device-dialog">
				<DialogHeader>
					<DialogTitle>Pair a device</DialogTitle>
					<DialogDescription>
						Connect another computer or phone running Lyra.
					</DialogDescription>
				</DialogHeader>
				<section>
					<h3>Nearby devices</h3>
					{nearby.length ? (
						nearby.map((device) => (
							<div
								className="setting-row"
								data-device-id={device.id}
								key={device.id}
							>
								<span>{device.name}</span>
								<Button
									size="sm"
									variant="outline"
									disabled={busy}
									onClick={() => void request({ action: "pair", device })}
								>
									Request access
								</Button>
							</div>
						))
					) : (
						<p className="settings-note">
							Searching for devices on the local network. If the other computer
							does not appear, exchange a pairing link below.
						</p>
					)}
					<p className="settings-note">
						For a nearby request, compare the verification code on both devices
						before approving.
					</p>
				</section>
				<section>
					<h3>Enter the other device's pairing link</h3>
					<form
						onSubmit={(e) => {
							e.preventDefault();
							if (!invite.trim().startsWith("lyra://pair/")) {
								setError(
									"Enter the full lyra://pair/ link from the other device. The verification code cannot locate a device.",
								);
								return;
							}
							void request({ action: "pair", invite: invite.trim() });
						}}
					>
						<div className="manual-pair">
							<Input
								aria-label="Other device pairing link"
								placeholder="lyra://pair/…"
								value={invite}
								onChange={(e) => setInvite(e.target.value)}
								disabled={busy}
							/>
							<Button size="sm" type="submit" disabled={busy || !invite.trim()}>
								Connect
							</Button>
						</div>
					</form>
					<p className="settings-note">
						On the other computer, open Add device and copy its link. This full
						link includes its addresses and authorizes pairing, just like
						scanning its QR code. Share it only with a device you trust.
					</p>
				</section>
				<section>
					<h3>This device's pairing link</h3>
					<Textarea
						aria-label="This device pairing link"
						readOnly
						value={snapshot?.invite ?? ""}
						rows={2}
					/>
					<Button
						size="sm"
						variant="outline"
						disabled={!snapshot?.invite}
						onClick={() => {
							void window.lyra
								.copyText(snapshot!.invite)
								.then(() => setCopied(true))
								.catch((e) => setError(String(e)));
						}}
					>
						{copied ? "Copied" : "Copy pairing link"}
					</Button>
					<p className="settings-note">
						Links work without multicast discovery. Both devices still need a
						reachable network route. If connection fails, check the firewall for
						Lyra and use a network that allows device-to-device connections.
					</p>
					<details>
						<summary>Show QR code for scanning</summary>
						{snapshot?.invite && <PairingQr value={snapshot.invite} />}
					</details>
				</section>
				{error && (
					<p role="alert" className="danger-text">
						{error}
					</p>
				)}
				<Button
					size="sm"
					variant="outline"
					aria-label="Close pairing"
					onClick={() => onOpenChange(false)}
				>
					Close
				</Button>
			</DialogContent>
		</Dialog>
	);
}
