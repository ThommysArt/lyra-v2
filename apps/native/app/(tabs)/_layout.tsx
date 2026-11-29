import { NativeTabs } from "expo-router/native-tabs";
import { useRouter, usePathname } from "expo-router";
import { Platform, View } from "react-native";
import { NativeCompactTabBar } from "expo-native-compact-tabs";
import { tabBarController } from "../../features/tab-controller";
import { useLyra } from "../../features/lyra";
import { useTheme } from "../../features/ui";
const routes = ["/", "/transfers", "/files", "/settings"] as const;
const items = [
	{
		key: "devices",
		label: "Devices",
		icon: require("../../assets/tab-icons/devices.png"),
	},
	{
		key: "transfers",
		label: "Transfers",
		icon: require("../../assets/tab-icons/transfers.png"),
	},
	{
		key: "files",
		label: "Files",
		icon: require("../../assets/tab-icons/files.png"),
	},
	{
		key: "settings",
		label: "Settings",
		icon: require("../../assets/tab-icons/settings.png"),
	},
];
export default function Layout() {
	const router = useRouter();
	const { fullscreen, composerVisible } = useLyra();
	const { colors, scheme } = useTheme();
	const pathname = usePathname();
	const compact = tabBarController.useCompact();
	return (
		<View style={{ flex: 1, backgroundColor: colors.bg }}>
			<NativeTabs hidden minimizeBehavior="never">
				<NativeTabs.Trigger name="index" />
				<NativeTabs.Trigger name="transfers" />
				<NativeTabs.Trigger name="files" />
				<NativeTabs.Trigger name="settings" />
			</NativeTabs>
			{!fullscreen && !composerVisible && (
				<NativeCompactTabBar
                    key={scheme}
					items={items}
					compact={compact}
					selectedIndex={Math.max(
						0,
						routes.indexOf(pathname as (typeof routes)[number]),
					)}
					tintColor={colors.fg}
					inactiveTintColor={colors.secondary}
					expandedHeight={94}
					compactHeight={82}
					expandedHorizontalInset={8}
					selectionDragEnabled
					onTabSelected={({ nativeEvent }) => {
						tabBarController.expand();
						const key = items[nativeEvent.index]?.key;
						const route = routes[nativeEvent.index];
						if (Platform.OS === "android" && key)
							tabBarController.scrollToTop(key, route === pathname);
						if (route && route !== pathname) router.navigate(route);
					}}
					style={{
						position: "absolute",
						left: 16,
						right: 16,
						bottom: 0,
						height: 94,
					}}
				/>
			)}
		</View>
	);
}
