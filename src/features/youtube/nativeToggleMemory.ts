export type NativeSubtitleToggleMemory = {
    defaultEnabled?: boolean;
    channels: Record<string, boolean>;
};

export type NativeToggleMemoryScope = {
    byChannel: boolean;
    channelKey: string | null;
};

export const NATIVE_TOGGLE_MEMORY_STORAGE_KEY = 'yt_subtitle_native_toggle_memory';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 频道键统一为去空白的小写形式；页面脚本取频道时已做过 decode。 */
export function normalizeNativeToggleChannelKey(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim().toLowerCase();
    return trimmed || null;
}

/** 存储里的旧数据可能缺字段或混入非布尔值，读取时统一清洗。 */
export function normalizeNativeToggleMemory(value: unknown): NativeSubtitleToggleMemory {
    if (!isRecord(value)) {
        return { defaultEnabled: undefined, channels: {} };
    }

    const channels: Record<string, boolean> = {};
    if (isRecord(value.channels)) {
        for (const [channel, enabled] of Object.entries(value.channels)) {
            const key = normalizeNativeToggleChannelKey(channel);
            if (key && typeof enabled === 'boolean') {
                channels[key] = enabled;
            }
        }
    }

    return {
        defaultEnabled: typeof value.defaultEnabled === 'boolean' ? value.defaultEnabled : undefined,
        channels
    };
}

/**
 * 恢复目标：按频道模式优先频道记录，再回退到全局记录；
 * 全局模式只使用全局记录，不读取其他频道的记录。
 */
export function resolveNativeToggleMemory(
    memory: NativeSubtitleToggleMemory,
    scope: NativeToggleMemoryScope
): boolean | null {
    const channelKey = normalizeNativeToggleChannelKey(scope.channelKey);
    if (scope.byChannel && channelKey && typeof memory.channels[channelKey] === 'boolean') {
        return memory.channels[channelKey];
    }
    return typeof memory.defaultEnabled === 'boolean' ? memory.defaultEnabled : null;
}

/**
 * 写入只影响当前范围：
 * - 按频道模式只写 channels[channelKey]，不碰 defaultEnabled；
 * - 全局模式只写 defaultEnabled，不碰频道记录；
 * - 按频道模式但频道未知时不写入，避免写错频道。
 */
export function mergeNativeToggleMemory(
    memory: NativeSubtitleToggleMemory,
    scope: NativeToggleMemoryScope,
    enabled: boolean
): NativeSubtitleToggleMemory {
    const channelKey = normalizeNativeToggleChannelKey(scope.channelKey);
    const normalized = normalizeNativeToggleMemory(memory);
    if (scope.byChannel) {
        if (!channelKey) return normalized;
        return {
            ...normalized,
            channels: {
                ...normalized.channels,
                [channelKey]: enabled
            }
        };
    }

    return {
        ...normalized,
        defaultEnabled: enabled
    };
}

/** 同一视频、同一范围和同一频道只恢复一次，避免 poll 重复切换。 */
export function buildNativeToggleRestoreKey(input: {
    videoId: string;
    byChannel: boolean;
    channelKey: string | null;
}): string {
    const channelKey = input.byChannel
        ? normalizeNativeToggleChannelKey(input.channelKey) ?? ''
        : '';
    return `${input.videoId}|${input.byChannel ? 'channel' : 'global'}|${channelKey}`;
}

/** 判断合并后的记忆是否与原来等价，避免重复写存储。 */
export function isSameNativeToggleMemory(
    left: NativeSubtitleToggleMemory,
    right: NativeSubtitleToggleMemory
): boolean {
    if (left.defaultEnabled !== right.defaultEnabled) return false;
    const leftKeys = Object.keys(left.channels);
    const rightKeys = Object.keys(right.channels);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((key) => left.channels[key] === right.channels[key]);
}
