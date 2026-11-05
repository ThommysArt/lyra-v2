import { useEffect } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useLyra } from "../../features/lyra";
export default function PairLink() {
	const { token } = useLocalSearchParams<{ token: string }>();
	const { setInvite } = useLyra();
	const router = useRouter();
	useEffect(() => {
		setInvite(`lyra://pair/${token}`);
		router.replace("/");
	}, [token]);
	return null;
}
