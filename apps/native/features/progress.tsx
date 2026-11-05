import { View } from "react-native";
export default function Progress({ value }: { value: number }) {
	return (
		<View
			accessibilityRole="progressbar"
			accessibilityValue={{ min: 0, max: 100, now: value * 100 }}
			style={{
				height: 4,
				backgroundColor: "#333",
				marginLeft: 37,
				borderRadius: 2,
			}}
		>
			<View
				style={{
					height: 4,
					width: `${value * 100}%`,
					backgroundColor: "#eee",
					borderRadius: 2,
				}}
			/>
		</View>
	);
}
