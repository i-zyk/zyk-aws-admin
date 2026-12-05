import { Link } from "expo-router";
import { Button } from "heroui-native";

export function PrivacyPolicyLink() {
	return (
		<Link asChild href="https://admin.izyk.online/privacy">
			<Button variant="ghost">隐私政策</Button>
		</Link>
	);
}
