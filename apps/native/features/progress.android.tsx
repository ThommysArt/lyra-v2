import { Host, LinearProgressIndicator } from "@expo/ui/jetpack-compose";
import { fillMaxWidth } from "@expo/ui/jetpack-compose/modifiers";
export default function Progress({ value }: { value: number }) {
	return (
		<Host
			matchContents={{ vertical: true }}
			style={{ width: "100%", paddingLeft: 37 }}
		>
			<LinearProgressIndicator progress={value} modifiers={[fillMaxWidth()]} />
		</Host>
	);
}
