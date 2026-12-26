import { type Snapshot, type Command, transferDiagnostics } from "@lyra-v2/protocol";
import { Text } from "../../features/text";
import Constants from "expo-constants";
import { useState, useEffect } from "react";
import { useRouter } from "expo-router";
import { AppState, Platform, View, Pressable, Alert, TextInput } from "react-native";
import * as Clipboard from "expo-clipboard";
import Native from "../../modules/lyra-engine";
import { useLyra } from "../../features/lyra";
import {
	Page,
	Button,
	Symbol,
	Switch,
	PairingLinkInput,
	useTheme,
} from "../../features/ui";
import { MyCode } from "../../features/pairing";
function TransferAlerts() {
	const { s } = useTheme();
	const { run } = useLyra();
	const [options, setOptions] = useState<Record<string, boolean>>({});
	const update = async (value = {}) => {
		setOptions(JSON.parse(await Native.notificationOptionsAsync(JSON.stringify(value))));
	};
	useEffect(() => {
		void update().catch(() => {});
		const sub = AppState.addEventListener("change", state => {
			if (state === "active") void update().catch(() => {});
		});
		return () => sub.remove();
	}, []);
	return <>
		<Text style={s.label}>TRANSFER NOTIFICATIONS</Text>
		{[
			["progress", "Show transfer progress"],
			["completion", "Completion alerts"],
			...(options.supported && options.progress ? [["promote", "Live updates for sends"]] : []),
		].map(([key, label]) => (
			<View style={s.row} key={key}>
				<Text style={s.body}>{label}</Text>
				<Switch label={label} value={!!options[key]} onValueChange={enabled => run(() => update({[key]: enabled}))}/>
			</View>
		))}
		{options.allowed === false && <Text style={s.small}>Notifications are off in Android. Transfers still work in Lyra.</Text>}
		{options.progress && options.promote && options.allowed && !options.promotionAllowed &&
			<Button title="Allow live updates in Android" onPress={() => run(() => Native.notificationSettingsAsync(true))}/>}
		<Text style={s.small}>Android controls status bar visibility. Add the Lyra transfers widget from your home screen to follow progress.</Text>
		<Button title="Android notification settings" onPress={() => run(() => Native.notificationSettingsAsync(false))}/>
	</>;
}

export default function Settings() {
	const { s, colors } = useTheme();

	const { snapshot, running, start, run, command, setInvite, media } =
		useLyra();
	const router = useRouter();
	const [folder, setFolder] = useState("");
	useEffect(() => {
		Native.receiveFolderAsync()
			.then(setFolder)
			.catch(() => {});
	}, []);
	const [captureOptions,setCaptureOptions]=useState({audio:true,quality:"responsive"});
 useEffect(()=>{void Native.screenOptionsAsync("{}").then(v=>setCaptureOptions(JSON.parse(v))).catch(()=>{});},[]);
 const [advanced, setAdvanced] = useState(false);
	const [code, setCode] = useState(false);
	const [link, setLink] = useState("");
	return (
		<Page title="Settings">
			<Text style={s.label}>USB ACCESSORY</Text><Text style={s.small}>To share via USB, choose Share screen, then USB cable. On the computer, choose View screen, then USB cable, and connect the accessory. Approve the Android prompt.</Text><View style={s.actions}><Button title="Connect accessory" onPress={()=>run(async()=>{const state=JSON.parse(await Native.usbAccessoryAsync(true));if(state.error)throw new Error(state.error);})}/><Button title="Disconnect accessory" onPress={()=>run(()=>Native.usbAccessoryAsync(false))}/></View>
            <Text style={s.label}>MIRRORING</Text>
            <View style={s.row}><Text style={s.body}>Include permitted app audio</Text><Switch label="Include permitted app audio" value={captureOptions.audio} onValueChange={enabled=>run(async()=>{if(enabled&&!(await Native.requestScreenAudioAsync()).granted)throw new Error("Allow audio recording to capture permitted app playback");setCaptureOptions(JSON.parse(await Native.screenOptionsAsync(JSON.stringify({audio:enabled}))));})}/></View>
            <View style={s.row}><Text style={s.body}>Higher resolution</Text><Switch label="Higher resolution" value={captureOptions.quality==="quality"} onValueChange={enabled=>run(async()=>setCaptureOptions(JSON.parse(await Native.screenOptionsAsync(JSON.stringify({quality:enabled?"quality":"responsive"})))) )}/></View>
            <Text style={s.small}>Changes apply to the next mirror session. Responsive mode limits the long edge to 1280 pixels; higher resolution uses 1920. Audio captures permitted media and games, never the microphone.</Text>
            {Platform.OS === "android" && <TransferAlerts/>}
            <Text style={s.label}>CONNECTIONS</Text>
            <View style={s.row}><View style={{flex:1,gap:6}}>
                <Text style={s.h2}>Connect Tailscale when needed</Text>
                <Text style={s.small}>For transfers and browsing on allowed devices. Connects the phone’s VPN and leaves it connected. Set up Tailscale first.</Text>
            </View><Switch label="Connect Tailscale when needed" value={snapshot?.autoTailscale??false} onValueChange={enabled=>run(()=>command({action:"setAutoTailscale",enabled}))}/></View>
			<View style={s.row}>
				<View style={{ flex: 1, gap: 6 }}>
					<Text style={s.h2}>Background connections</Text>
					<Text style={s.small}>Keep paired devices within reach.</Text>
				</View>
				<Switch
					value={running}
					label="Background connections"
					onValueChange={(value) =>
						run(
							value
								? start
								: async () => {
										await media.current?.stop();
										await Native.stopAsync();
									},
						)
					}
				/>
			</View>
			<View style={s.row}>
				<View style={{ flex: 1, gap: 6 }}>
					<Text style={[s.h2, { fontSize: 16 }]}>
						Accept files automatically
					</Text>
					<Text style={s.small}>From paired devices only.</Text>
				</View>
				<Switch
					value={snapshot?.autoAccept ?? false}
					label="Accept files automatically"
					onValueChange={(enabled) =>
						run(() => command({ action: "setAutoAccept", enabled }))
					}
				/>
			</View>
			<View style={s.row}>
				<View style={{ flex: 1, gap: 4 }}>
					<Text style={s.h2}>Received files</Text>
					<Text style={s.small}>
						{folder
							? decodeURIComponent(folder.split("%3A").pop() || folder)
							: "Downloads / lyra"}
					</Text>
				</View>
				<Button
					title="Choose folder"
					onPress={() =>
						run(async () => setFolder(await Native.chooseReceiveFolderAsync()))
					}
				/>
			</View>
			{folder && (
				<Button
					title="Use Downloads / lyra"
					onPress={() =>
						run(async () => setFolder(await Native.resetReceiveFolderAsync()))
					}
				/>
			)}

			<Text style={s.label}>PAIRING</Text>
			<View style={s.row}>
				<Text style={s.body}>Your pairing code</Text>
				<Button
					title="Show code"
					onPress={() =>
						run(async () => {
							if (!running) await start();
							setCode(true);
						})
					}
				/>
			</View>
			<Text style={s.label}>PAIRED DEVICES</Text><Text selectable style={s.small}>Your endpoints: {[snapshot?.device.address, ...(snapshot?.device.endpoints ?? [])].filter((a, i, all) => a && all.indexOf(a) === i).join(", ")}</Text>
			{snapshot?.peers.map((p) => (
				<View style={s.row} key={p.device.id}>
					<View style={{flex: 1, gap: 8}}><Text style={s.body}>{p.device.name}</Text><View style={s.row}><Text style={[s.small,{flex:1}]}>Automatically approve screen sharing</Text><Switch label={`Automatically approve screen sharing for ${p.device.name}`} value={p.autoApproveScreen===true} onValueChange={enabled=>run(()=>command({action:"setScreenApproval",peerId:p.device.id,enabled}))}/></View><PeerNetworkSettings peer={p} save={value => run(async () => { await media.current?.peerRevoked(p.device.id); await command(value); })} /></View>
					<Pressable
						accessibilityRole="button"
						accessibilityLabel={`Remove ${p.device.name}`}
						onPress={() =>
							Alert.alert("Remove pairing?", p.device.name, [
								{ text: "Cancel", style: "cancel" },
								{
									text: "Remove",
									style: "destructive",
									onPress: () =>
										run(() =>
											command({ action: "unpair", peerId: p.device.id }),
										),
								},
							])
						}
					>
						<Symbol name="minus-circle" color="#888" />
					</Pressable>
				</View>
			))}
			<Pressable
				accessibilityRole="button"
				accessibilityLabel="Advanced"
				onPress={() => setAdvanced(!advanced)}
				style={[s.row, { marginTop: 24 }]}
			>
				<Text style={s.body}>Advanced</Text>
				<Symbol name={advanced ? "chevron-up" : "chevron-down"} size={18} />
			</Pressable>
			{advanced && (
				<View style={{ gap: 16, paddingVertical: 20 }}>
					<Button
						title="Copy transfer diagnostics"
						onPress={() =>
							run(async () =>
								Clipboard.setStringAsync(
									transferDiagnostics(
										await command({ action: "snapshot" }),
										Constants.expoConfig?.extra?.lyraRelease?.label || "dev",
									),
								),
							)
						}
					/>
					<Button
						title="Copy pairing link"
						onPress={() =>
							run(() => Clipboard.setStringAsync(snapshot?.invite || ""))
						}
					/>
					<PairingLinkInput value={link} onChangeText={setLink} />
					<View style={s.actions}>
						<Button
							title="Paste link"
							onPress={() =>
								run(async () => setLink(await Clipboard.getStringAsync()))
							}
						/>
						<Button
							title="Connect"
							disabled={!link}
							onPress={() => {
								setInvite(link);
								router.navigate("/");
							}}
						/>
					</View>
				</View>
			)}
			<Text style={[s.small, { marginTop: 40 }]}>
				Lyra{" "}
				{Constants.expoConfig?.extra?.lyraRelease?.label ??
					Constants.expoConfig?.version}
			</Text>
			<MyCode visible={code} onClose={() => setCode(false)} />
		</Page>
	);
}

function PeerNetworkSettings({peer, save}: {peer: Snapshot["peers"][number]; save: (value: Command) => void}) {
 const {s, colors} = useTheme();
 const [address, setAddress] = useState(peer.network?.endpoints.join(", ") ?? "");
 const update = (allowTailscale: boolean) => save({action: "setPeerNetwork", peerId: peer.device.id, allowTailscale, endpoints: address.split(",").map(a => a.trim()).filter(Boolean)});
 return <View style={{gap: 8}}>
  <View style={s.row}><Text style={[s.small, {flex: 1}]}>{peer.network?.allowTailscale ? "Local first, Tailscale fallback" : "Local only (default)"}</Text><Switch label={`Allow Tailscale for ${peer.device.name}`} value={peer.network?.allowTailscale ?? false} onValueChange={update} /></View>
  <TextInput accessibilityLabel={`Alternate endpoints for ${peer.device.name}`} placeholder="https://100.x.x.x:port" placeholderTextColor={colors.fg} style={[s.body, {borderWidth: 1, borderColor: colors.fg, borderRadius: 8, padding: 8, fontFamily: "DMSans_400Regular"}]} autoCapitalize="none" autoCorrect={false} value={address} onChangeText={setAddress} />
  <Button title="Save addresses" onPress={() => update(peer.network?.allowTailscale ?? false)} />
  <Text style={s.small}>Use HTTPS IP addresses from the other device's Settings, separated by commas. Enable Tailscale on both devices. Screen video also needs a working media route.</Text>
 </View>;
}
