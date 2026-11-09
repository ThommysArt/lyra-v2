import {Text} from "../../features/text";
import BottomSheet, {BottomSheetView} from "@gorhom/bottom-sheet";
import { useState } from "react";
import { View,  Linking } from "react-native";
import type { ErrorBoundaryProps } from "expo-router";
import Progress from "../../features/progress";
import { bytes, orderedTransfers, transferSpeed } from "@lyra-v2/protocol";
import { useLyra } from "../../features/lyra";
import { Page, Button, Symbol, useTheme } from "../../features/ui";
export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
	const { s, colors } = useTheme();

	return (
		<Page title="Transfers">
			<Text style={s.body}>Transfers could not be displayed.</Text>
			<Button
				title="Try again"
				onPress={() => void retry()}
				style={{ alignSelf: "flex-start", marginTop: 20 }}
			/>
		</Page>
	);
}
export default function Transfers() {
	const { s, colors } = useTheme();

	const [composing, setComposing] = useState(false);
	const { snapshot, run, command, sendFiles, busy } = useLyra();
	return (
		<View style={{flex:1}}><Page
			title="Transfers"
			action={
				<Button title="New transfer" onPress={() => setComposing(!composing)} />
			}
		>

			{!snapshot?.transfers.length && (
				<View style={s.empty}>
					<Symbol name="repeat" size={36} color="#777" />
					<Text style={s.h2}>No transfers yet</Text>
				</View>
			)}
			{orderedTransfers(snapshot?.transfers ?? []).map((t) => (
				<View
					key={t.id}
					style={{
						borderBottomWidth: 1,
						borderColor: "#282828",
						paddingVertical: 16,
						gap: 12,
					}}
				>
					<View style={{ flexDirection: "row", gap: 16 }}>
						<Symbol
							name={
								t.direction === "send" ? "arrow-up-right" : "arrow-down-left"
							}
							color="#888"
						/>
						<View style={{ flex: 1, gap: 7 }}>
							<Text style={[s.h2, { fontSize: 16 }]}>{t.name}</Text>
							<Text style={s.small}>
								{bytes(t.offset)} / {bytes(t.size)}
								{transferSpeed(t) ? ` · ${transferSpeed(t)}` : ""} ·{" "}
								{t.state === "finalizing" ? "Saving to Downloads" : t.state}
							</Text>
						</View>
					</View>
					{!["complete", "cancelled"].includes(t.state) && (
						<Progress
							value={Math.max(0, Math.min(1, t.offset / (t.size || 1)))}
						/>
					)}
					{t.error && (
						<Text style={[s.small, { color: colors.error, paddingLeft: 37 }]}>
							{t.error}
						</Text>
					)}
					<View style={[s.actions, { paddingLeft: 37 }]}>
						{t.state === "offered" && (
							<Button
								title="Accept"
								primary
								onPress={() =>
									run(() => command({ action: "acceptTransfer", id: t.id }))
								}
							/>
						)}
						{t.direction === "send" && t.state === "paused" && (
							<Button
								title="Resume"
								onPress={() =>
									run(() => command({ action: "resume", id: t.id }))
								}
							/>
						)}
						{!["complete", "cancelled"].includes(t.state) && (
							<Button
								title="Cancel"
								onPress={() =>
									run(() => command({ action: "cancel", id: t.id }))
								}
							/>
						)}
						{t.direction === "receive" &&
							t.state === "complete" &&
							t.destination?.startsWith("content:") && (
								<Button
									title="Open file"
									onPress={() => run(() => Linking.openURL(t.destination!))}
								/>
							)}
					</View>
				</View>
			))}
		</Page>
			{composing && (<BottomSheet index={0} snapPoints={["42%"]} enablePanDownToClose onClose={()=>setComposing(false)} backgroundStyle={{backgroundColor:colors.surface}} handleIndicatorStyle={{backgroundColor:colors.secondary}}><BottomSheetView style={{gap:12,padding:20,paddingBottom:36}}>
					<Text style={s.h2}>Send to</Text>
					{snapshot?.peers
						.filter((p) => p.confirmed)
						.map((p) => (
							<Button
								key={p.device.id}
								title={p.device.name}
								disabled={busy}
								onPress={() =>
									run(async () => {
										await sendFiles(p.device.id);
										setComposing(false);
									})
								}
							/>
						))}
					{!snapshot?.peers.length && (
						<Text style={s.body}>Pair a device from Devices first.</Text>
					)}
</BottomSheetView></BottomSheet>)}
</View>
	);
}
