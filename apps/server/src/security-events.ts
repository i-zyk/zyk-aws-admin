import {
	EventBridgeClient,
	PutEventsCommand,
} from "@aws-sdk/client-eventbridge";
import type {
	SecurityEvent,
	SecurityEventHandler,
} from "@zyk-aws-admin/auth/security";

/** 事件来源和类型：infra/security/template.yaml 的规则按这两个字段匹配，两边要一致 */
export const SECURITY_EVENT_SOURCE = "zyk-aws-admin.auth";
const DETAIL_TYPES: Record<SecurityEvent["type"], string> = {
	"ip-blocked": "IP Blocked",
};

/**
 * 把安全事件发到 EventBridge 的安全总线；没有配置总线（本地开发、PR 预览）时只记日志。
 * 发送失败只记日志：拉黑已经写进数据库，应用层的拦截不依赖事件。
 */
export function createSecurityEventPublisher(
	busName: string | undefined
): SecurityEventHandler {
	if (!busName) {
		return (event) => {
			console.info("未配置安全事件总线，跳过发送", { type: event.type });
			return Promise.resolve();
		};
	}
	const client = new EventBridgeClient({});
	return async (event) => {
		try {
			const result = await client.send(
				new PutEventsCommand({
					Entries: [
						{
							Detail: JSON.stringify(event),
							DetailType: DETAIL_TYPES[event.type],
							EventBusName: busName,
							Source: SECURITY_EVENT_SOURCE,
						},
					],
				})
			);
			if (result.FailedEntryCount) {
				console.error("安全事件发送失败", result.Entries?.[0]?.ErrorCode);
			}
		} catch (error) {
			console.error("安全事件发送失败", error);
		}
	};
}
