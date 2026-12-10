import { useSystemAppearance } from "../contexts/app-theme-context";
import {Text} from "./text";
import React, { useEffect } from "react";
import {
	Pressable,
	
	StyleSheet,
	ScrollView,
	type FlatListProps,
	View,
	type ViewStyle,
	Platform,
	useColorScheme,
} from "react-native";
import {Text as ComposeText} from "@expo/ui/jetpack-compose";
import { semantics } from "@expo/ui/jetpack-compose/modifiers";
import Animated from "react-native-reanimated";
import { tabBarController } from "./tab-controller";
import { Feather } from "@expo/vector-icons";
import {
	Host,
	Button as ExpoButton,
	Switch as ExpoSwitch,
	TextInput as ExpoInput,
	useNativeState,
} from "@expo/ui";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLyra } from "./lyra";
const baseColors = {
	bg: "#0a0a0a",
	fg: "#ededed",
	secondary: "#888888",
	line: "#282828",
	surface: "#161616",
	error: "#ffb4ab",
};
export function Symbol({
	name,
	size = 21,
	color,
}: {
	name: React.ComponentProps<typeof Feather>["name"];
	size?: number;
	color?: string;
}) {
	const { s, colors } = useTheme();

	return <Feather name={name} size={size} color={color ?? colors.fg} />;
}
export function Button({
	title,
	onPress,
	primary = false,
	disabled = false,
	style,
}: {
	title: string;
	onPress: () => void;
	primary?: boolean;
	disabled?: boolean;
	icon?: React.ComponentProps<typeof Feather>["name"];
	style?: ViewStyle;
}) {
	return (
		<ThemedHost matchContents seedColor="#bdbdbd" style={style}>
			<ExpoButton
				label={title}
				onPress={onPress}
				disabled={disabled}
				variant={primary ? "filled" : "outlined"}
				style={{ borderRadius: 999, height: 44 }}
			><ComposeText style={{fontFamily:"DMSans_500Medium", fontSize:14}}>{title}</ComposeText></ExpoButton>
		</ThemedHost>
	);
}
export function Switch({
	value,
	onValueChange,
	label,
}: {
	value: boolean;
	onValueChange: (value: boolean) => void;
	label: string;
}) {
	return (
		<ThemedHost matchContents seedColor="#bdbdbd">
			<ExpoSwitch
				value={value}
				onValueChange={onValueChange}
				modifiers={
					Platform.OS === "android"
						? [semantics({ contentDescription: label })]
						: undefined
				}
			/>
		</ThemedHost>
	);
}
export function TextEditor({value,onChangeText,readOnly=false}:{value:string;onChangeText:(text:string)=>void;readOnly?:boolean}) {
 const state=useNativeState(value);
 useEffect(()=>{state.value=value},[value,state]);
 return <ThemedHost seedColor="#bdbdbd" style={{height:150,width:"100%"}}><ExpoInput value={state} onChangeText={onChangeText} multiline editable={!readOnly} accessibilityLabel={readOnly?"Received text":"Text to send"} placeholder="Write or paste text…" textStyle={{fontFamily:"DMSans_400Regular"}} style={{height:150,borderRadius:20,padding:14}} /></ThemedHost>;
}
export function PairingLinkInput({
	value,
	onChangeText,
}: {
	value: string;
	onChangeText: (value: string) => void;
}) {
	const state = useNativeState(value);
	useEffect(() => {
		state.value = value;
	}, [value, state]);
	return (
		<ThemedHost
			matchContents={{ vertical: true }}
			style={{ width: "100%" }}
			seedColor="#bdbdbd"
		>
			<ExpoInput
				value={state}
				onChangeText={onChangeText}
				accessibilityLabel="Pairing link"
				placeholder="lyra://pair/…"
				autoCapitalize="none"
				autoCorrect={false}
                textStyle={{fontFamily:"DMSans_400Regular"}}
				style={{
					borderWidth: 1,
					borderColor: "#444",
					borderRadius: 24,
					padding: 16,
				}}
			/>
		</ThemedHost>
	);
}

export function Page<Item>({
	title,
	action,
	children,
	list,
}: {
	title: string;
	action?: React.ReactNode;
	children?: React.ReactNode;
	list?: Pick<FlatListProps<Item>, "data" | "renderItem" | "keyExtractor" | "ListEmptyComponent" | "onEndReached"> & {
		intro?: React.ReactNode;
		footer?: React.ReactNode;
	};
}) {
	const { s, colors } = useTheme();

	const { error, setError } = useLyra();
	const { scrollRef, onScroll } = tabBarController.useCollapsingScroll(
		title.toLowerCase(),
	);
	const insets = useSafeAreaInsets();
	const header = (
		<>
				<View style={s.header}>
					<Text style={s.h1}>{title}</Text>
					{action}
				</View>
				{error ? (
					<Pressable
						accessibilityRole="button"
						accessibilityLabel="Dismiss error"
						onPress={() => setError("")}
						style={s.error}
					>
						<Text style={{ color: colors.error, flex: 1 }}>{error}</Text>
						<Symbol name="x" size={16} />
					</Pressable>
				) : null}
		</>
	);
	const scrollProps = {
		onScroll,
		scrollEventThrottle: 16,
		contentContainerStyle: {
			paddingTop: insets.top + 20,
			paddingHorizontal: 20,
			paddingBottom: insets.bottom + 106,
		},
		showsVerticalScrollIndicator: false,
	};
	const bindList = React.useCallback((view: React.ElementRef<typeof Animated.FlatList> | null) => {
		// RN types its responder as an element, but the default list scroll component returns its ScrollView.
		scrollRef.current = (view?.getScrollResponder() as unknown as ScrollView) ?? null;
	}, [scrollRef]);
	return (
		<View style={s.page}>
			{list ? (
				<>
					<Animated.FlatList
						{...scrollProps}
						data={list.data}
						renderItem={list.renderItem}
						keyExtractor={list.keyExtractor}
						onEndReached={list.onEndReached}
						ListEmptyComponent={list.ListEmptyComponent}
						ref={bindList}
						ListHeaderComponent={<>{header}{list.intro}</>}
						ListFooterComponent={list.footer ? <>{list.footer}</> : undefined}
						initialNumToRender={12}
						windowSize={7}
					/>
					{children}
				</>
			) : (
				<Animated.ScrollView ref={scrollRef} {...scrollProps}>
					{header}
					{children}
				</Animated.ScrollView>
			)}
		</View>
	);
}
const baseStyles = StyleSheet.create({
	page: { flex: 1, backgroundColor: baseColors.bg },
	header: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		marginBottom: 32,
	},
	h1: {
		color: baseColors.fg,
		 fontSize: 30,
		fontFamily: "DMSans_600SemiBold",
		letterSpacing: -1,
	},
	h2: {
		color: baseColors.fg,
		 fontSize: 19,
		fontFamily: "DMSans_500Medium",
		letterSpacing: -0.4,
	},
	body: { color: baseColors.secondary, fontFamily: "DMSans_400Regular", fontSize: 14, lineHeight: 22 },
	small: { color: baseColors.secondary, fontFamily: "DMSans_400Regular", fontSize: 12, lineHeight: 18 },
	label: { color: "#777", fontFamily: "DMSans_400Regular", fontSize: 12, marginTop: 30, marginBottom: 12 },
	button: {
		borderWidth: 1,
		borderColor: "#353535",
		borderRadius: 999,
		paddingHorizontal: 17,
		paddingVertical: 13,
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "center",
		gap: 9,
	},
	buttonText: { color: baseColors.fg,  fontSize: 14, fontFamily: "DMSans_500Medium" },
	primary: { backgroundColor: baseColors.fg, borderColor: baseColors.fg },
	row: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: 16,
		paddingVertical: 20,
		borderBottomWidth: 1,
		borderBottomColor: baseColors.line,
	},
	actions: { flexDirection: "row", gap: 10, flexWrap: "wrap" },
	error: {
		borderBlockColor: "#633",
		borderTopWidth: 1,
		borderBottomWidth: 1,
		paddingVertical: 12,
		marginBottom: 20,
		flexDirection: "row",
		alignItems: "center",
		gap: 12,
	},
	empty: { paddingVertical: 48, alignItems: "center", gap: 16 },
	input: {
		color: baseColors.fg,
		borderWidth: 1,
		borderColor: "#333",
		borderRadius: 10,
		padding: 14,
		fontFamily: "DMSans_400Regular", fontSize: 13,
	},
	modal: { flex: 1, backgroundColor: baseColors.bg, padding: 24 },
	modalHeader: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		marginBottom: 28,
	},
	verification: {
		color: baseColors.fg,
		fontFamily: "DMSans_400Regular", fontSize: 30,
		fontVariant: ["tabular-nums"],
		letterSpacing: 4,
		marginVertical: 20,
	},
	divider: { height: 1, backgroundColor: baseColors.line, marginVertical: 24 },
});

export function useTheme() {
	const scheme = useSystemAppearance();
	const colors =
		scheme === "dark"
			? baseColors
			: {
					bg: "#fafafa",
					fg: "#171717",
					secondary: "#626262",
					line: "#dedede",
					surface: "#efefef",
					error: "#b42318",
				};
	const s = {
		...baseStyles,
		page: { ...baseStyles.page, backgroundColor: colors.bg },
		modal: { ...baseStyles.modal, backgroundColor: colors.bg },
		row: { ...baseStyles.row, borderBottomColor: colors.line },
		h1: { ...baseStyles.h1, color: colors.fg },
		h2: { ...baseStyles.h2, color: colors.fg },
		body: { ...baseStyles.body, color: colors.secondary },
		small: { ...baseStyles.small, color: colors.secondary },
		label: { ...baseStyles.label, color: colors.secondary },
        button: { ...baseStyles.button, borderColor: colors.line },
        buttonText: { ...baseStyles.buttonText, color: colors.fg },
        primary: { ...baseStyles.primary, backgroundColor: colors.fg, borderColor: colors.fg },
		input: { ...baseStyles.input, color: colors.fg, borderColor: colors.line },
		verification: { ...baseStyles.verification, color: colors.fg },
		divider: { ...baseStyles.divider, backgroundColor: colors.line },
	};
	return { colors, s, scheme };
}

function ThemedHost(props: React.ComponentProps<typeof Host>) { const scheme=useSystemAppearance(); return <Host {...props} key={scheme} colorScheme={scheme}/>; }
