import {Text as RNText,StyleSheet,type TextProps} from "react-native";
export function Text(props:TextProps){const style=StyleSheet.flatten(props.style);const weight=Number(style?.fontWeight)||400;return <RNText {...props} style={[{fontFamily:weight>=700?"DMSans_700Bold":weight>=600?"DMSans_600SemiBold":weight>=500?"DMSans_500Medium":"DMSans_400Regular"},props.style]}/>;}
