import { useState } from "react";
import { View, TextInput } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { useLyra } from "./lyra";
import { Text } from "./text";
import { Button, useTheme } from "./ui";
import Native from "../modules/lyra-engine";
export function PlaybackPanel() {
	const { snapshot, selected, command, run } = useLyra();
	const { s, colors } = useTheme();
	const [url, setUrl] = useState("");
	return (
		<View style={{ gap: 12, paddingVertical: 20 }}>
			<Text style={s.h2}>Play on device</Text>
			<Text style={s.small}>
				Choose a paired destination, then play original media there.
			</Text>
			<Button
				title="Choose video or audio"
				disabled={!selected}
				onPress={() =>
					run(async () => {
						const files = await DocumentPicker.getDocumentAsync({
							type: ["video/*", "audio/*"],
							copyToCacheDirectory: false,
						});
						if (!files.canceled) {
							const f = files.assets[0];
							await Native.playUriAsync(selected, f.uri, f.name);
						}
					})
				}
			/>
			<TextInput
				accessibilityLabel="Direct media URL"
				style={s.input}
				placeholder="Direct HTTPS video or audio URL"
				placeholderTextColor={colors.secondary}
				autoCapitalize="none"
				value={url}
				onChangeText={setUrl}
			/>
			<Button
				title="Play URL"
				disabled={!selected || !url}
				onPress={() =>
					run(() =>
						command({
							action: "playbackStart",
							peerId: selected,
							title: "Online media",
							source: { kind: "remote-media", url },
						}),
					)
				}
			/>
			{snapshot?.playback
				?.filter((p) => p.status !== "stopped")
				.map((p) => {
					const control = (value: Record<string, unknown>) =>
						run(() =>
							command({ action: "playbackControl", id: p.id, ...value }),
						);
					return (
						<View
							key={p.id}
							style={{
								gap: 8,
								paddingVertical: 12,
								borderBottomWidth: 1,
								borderColor: colors.line,
							}}
						>
							<Text style={s.h2}>{p.title}</Text>
							<Text style={s.small}>
								{p.status}
								{p.error ? ` · ${p.error}` : ""}
							</Text>
							<View style={s.actions}>
								{p.status === "incoming" ? (
									<Button
										title="Allow playback"
										onPress={() =>
											run(async () => {
												await command({ action: "playbackAccept", id: p.id });
												await Native.openPlaybackAsync(p.id);
											})
										}
									/>
								) : (
									<>
										{p.direction === "receive" && (
											<Button
												title="Open player"
												onPress={() =>
													run(() => Native.openPlaybackAsync(p.id))
												}
											/>
										)}
										<Button
											title={p.status === "playing" ? "Pause" : "Play"}
											onPress={() =>
												control({
													command: p.status === "playing" ? "pause" : "play",
												})
											}
										/>
										<Button
											title="Back 10s"
											disabled={!p.duration}
											onPress={() =>
												control({
													command: "seek",
													position: Math.max(0, p.position - 10),
												})
											}
										/>
										<Button
											title="Forward 10s"
											disabled={!p.duration}
											onPress={() =>
												control({
													command: "seek",
													position: Math.min(p.duration, p.position + 10),
												})
											}
										/>
										<Button
											title="Volume −"
											onPress={() =>
												control({
													command: "volume",
													volume: Math.max(0, p.volume - 0.1),
												})
											}
										/>
										<Button
											title="Volume +"
											onPress={() =>
												control({
													command: "volume",
													volume: Math.min(1, p.volume + 0.1),
												})
											}
										/>
									</>
								)}
								<Button
									title={p.status === "incoming" ? "Decline" : "Stop"}
									onPress={() => control({ command: "stop" })}
								/>
							</View>
						</View>
					);
				})}
		</View>
	);
}
