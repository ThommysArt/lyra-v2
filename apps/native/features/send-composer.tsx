import React, { useEffect, useState } from "react";
import { Modal, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import BottomSheet, {
	BottomSheetBackdrop,
	BottomSheetScrollView,
} from "@gorhom/bottom-sheet";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import { bytes } from "@lyra-v2/protocol";
import Native from "../modules/lyra-engine";
import { useLyra, type SendItem } from "./lyra";
import { Text } from "./text";
import { Button, Switch, TextEditor, useTheme } from "./ui";

export function SendComposer() {
	const {
		composerVisible,
		closeComposer,
		shared,
		sendItems,
		snapshot,
		selected,
		setSelected,
		setError, command,
	} = useLyra();
	const { s, colors } = useTheme();
	const insets = useSafeAreaInsets();
	const [bundle,setBundle]=useState(false);
	const [items, setItems] = useState<SendItem[]>([]),
		[text, setText] = useState(""),
		[editing, setEditing] = useState(false),
		[busy, setBusy] = useState(false),
		[error, setLocalError] = useState("");
	const [apps, setApps] = useState<{ name: string; packageId: string }[]>([]);
	const merge = (values: SendItem[]) =>
		setItems((prev) => [
			...prev,
			...values.filter((v) => !prev.some((p) => p.uri === v.uri)),
		]);
	useEffect(() => {
		if (composerVisible) merge(shared);
	}, [composerVisible, shared]);
	const run = (fn: () => Promise<unknown>) => {
		setBusy(true);
		setLocalError("");
		void fn()
			.catch((e) => setLocalError(String(e.message || e)))
			.finally(() => setBusy(false));
	};
	const pick = (kind: string) =>
		run(async () => {
			if (kind === "file") {
				const result = await DocumentPicker.getDocumentAsync({
					multiple: true,
					copyToCacheDirectory: false,
				});
				if (!result.canceled)
					merge(
						result.assets.map((f) => ({
							uri: f.uri,
							name: f.name,
							size: f.size,
							kind: "file",
						})),
					);
			} else merge(JSON.parse(await Native.pickContentAsync(kind)));
		});
	const send = () =>
		run(async () => {
			if (!selected) throw new Error("Choose a destination");
			let pending = items;
			if (text.length) {
				const staged: SendItem = JSON.parse(await Native.stageTextAsync(text));
				pending = [...items, staged];
				setItems(pending);
				setText("");
			}
			// Remove only items actually queued. A later failure leaves the remaining draft intact.
			if(bundle && pending.length>1){
                await sendItems(selected, pending, true);
                setItems([]);
                setBundle(false);
            } else for (const item of pending) {
				await sendItems(selected, [item]);
				setItems((prev) => prev.filter((f) => f.uri !== item.uri));
			}
			setError("");
			setApps([]);
			setEditing(false);
			closeComposer();
		});
	const peers = snapshot?.peers.filter((p) => p.confirmed) ?? [];
	return (
		<Modal
			visible={composerVisible}
			transparent
			animationType="fade"
			statusBarTranslucent
			navigationBarTranslucent
			onRequestClose={() => {
				if (!busy) closeComposer();
			}}
		>
			<GestureHandlerRootView style={{ flex: 1 }}>
				<BottomSheet
					index={0}
					snapPoints={["85%"]}
					enableDynamicSizing={false}
					enablePanDownToClose={!busy}
					onClose={closeComposer}
					keyboardBehavior="interactive"
					android_keyboardInputMode="adjustResize"
					backgroundStyle={{
						backgroundColor: colors.surface,
						borderRadius: 28,
					}}
					handleIndicatorStyle={{ backgroundColor: colors.secondary }}
					backdropComponent={(props) => (
						<BottomSheetBackdrop
							{...props}
							appearsOnIndex={0}
							disappearsOnIndex={-1}
							pressBehavior={busy ? "none" : "close"}
						/>
					)}
				>
					<BottomSheetScrollView
						keyboardShouldPersistTaps="handled"
						contentContainerStyle={{
							padding: 20,
							paddingBottom: insets.bottom + 24,
							gap: 16,
						}}
					>
						<View style={s.header}>
							<Text style={s.h2}>New transfer</Text>
							<Button title="Close" disabled={busy} onPress={closeComposer} />
						</View>
						<View style={s.actions}>
							<Button
								title="File"
								disabled={busy}
								onPress={() => pick("file")}
							/>
							<Button
								title="Media"
								disabled={busy}
								onPress={() => pick("media")}
							/>
							<Button
								title="Audio"
								disabled={busy}
								onPress={() => pick("audio")}
							/>
							<Button
								title="Paste"
								disabled={busy}
								onPress={() =>
									run(async () => {
										const clip = JSON.parse(await Native.pasteContentAsync());
										merge(clip.files ?? []);
										if (clip.text) {
											setText((t) => (t ? t + "\n" + clip.text : clip.text));
											setEditing(true);
										} else if (!clip.files?.length)
											throw new Error("The clipboard is empty");
									})
								}
							/>
							<Button
								title="Text"
								disabled={busy}
								onPress={() => setEditing((v) => !v)}
							/>
							<Button
								title="Folder"
								disabled={busy}
								onPress={() => pick("folder")}
							/>
							<Button
								title="App"
								disabled={busy}
								onPress={() =>
									run(async () =>
										setApps(JSON.parse(await Native.listAppsAsync())),
									)
								}
							/>
						</View>
						{apps.length > 0 && (
							<View style={{ gap: 8 }}>
								<View style={s.actions}>
									<Text style={s.h2}>Choose an app</Text>
									<Button
										title="Done"
										disabled={busy}
										onPress={() => setApps([])}
									/>
								</View>
								<Text style={s.small}>
									App packages only. Split apps are bundled as .apks archives;
									app data is excluded.
								</Text>
								{apps.map((app) => (
									<Button
										key={app.packageId}
										title={app.name}
										disabled={busy}
										onPress={() =>
											run(async () => {
												merge([
													JSON.parse(
														await Native.exportAppAsync(app.packageId),
													),
												]);
												setApps([]);
											})
										}
									/>
								))}
							</View>
						)}
						{editing && (
							<View style={{ gap: 8 }}>
								<Text style={s.h2}>Text</Text>
								<TextEditor value={text} onChangeText={setText} />
								<Text style={s.small}>
									Up to 256 KB. Sent as a text message and saved as a .txt file.
								</Text>
							</View>
						)}
						{items.map((item) => (
							<View
								key={item.uri}
								style={{ flexDirection: "row", gap: 12, alignItems: "center" }}
							>
								<View style={{ flex: 1 }}>
									<Text style={s.body}>{item.name}</Text>
         {item.url&&<Button title="Play media URL" disabled={!selected||busy} onPress={()=>run(async()=>{await command({action:"playbackStart",peerId:selected,title:"Shared media",source:{kind:"remote-media",url:item.url}});closeComposer();})}/>}
         {(item.kind === "media" || /\.(mp4|webm|mkv|mov|mp3|m4a|wav|ogg|flac)$/i.test(item.name)) && <Button title="Play on device" disabled={!selected||busy} onPress={()=>run(async()=>{await Native.playUriAsync(selected,item.uri,item.name);closeComposer();})}/>}
									{item.size !== undefined && (
										<Text style={s.small}>{bytes(item.size)}</Text>
									)}
								</View>
								<Button
									title="Remove"
									disabled={busy}
									onPress={() =>
										setItems((v) => v.filter((f) => f.uri !== item.uri))
									}
								/>
							</View>
						))}
						{items.some((i) => i.kind === "folder") && (
							<Text style={s.small}>Folders are sent as ZIP archives.</Text>
						)}
						{items.length>1 && <View style={s.row}>
                            <View style={{flex:1}}><Text style={s.body}>Send as one ZIP</Text>
                            <Text style={s.small}>Uses temporary space for a copy of the selected files.</Text></View>
                            <Switch label="Send as one ZIP" value={bundle} onValueChange={setBundle}/>
                        </View>}
                        <Text style={s.h2}>Send to</Text>
						<View style={s.actions}>
							{peers.map((p) => (
								<Button
									key={p.device.id}
									title={p.device.name}
									primary={p.device.id === selected}
									disabled={busy}
									onPress={() => setSelected(p.device.id)}
								/>
							))}
						</View>
						{!peers.length && (
							<Text style={s.body}>Pair a device from Devices first.</Text>
						)}
						{error && (
							<Text style={{ color: colors.error }} accessibilityRole="alert">
								{error}
							</Text>
						)}
						<Button
							title={busy ? "Preparing…" : "Send"}
							primary
							disabled={
								busy ||
								!selected ||
								(!items.length && !text.length) ||
								!peers.some((p) => p.device.id === selected)
							}
							onPress={send}
						/>
					</BottomSheetScrollView>
				</BottomSheet>
			</GestureHandlerRootView>
		</Modal>
	);
}
