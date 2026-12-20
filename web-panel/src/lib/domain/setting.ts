export interface Setting {
    key: string;
    value: string;
    type: string; // "string" | "int" | "bool" | "json"
    category: string;
    description: string;
    label: string;
    sensitive?: boolean;
    requires_restart?: boolean;
}

export interface SettingsGrouped {
    [category: string]: Setting[];
}

/** Every setting's saved value by key, whatever group it sits in. */
export function flattenSettings(grouped?: SettingsGrouped): Record<string, string> {
    const out: Record<string, string> = {}
    for (const list of Object.values(grouped ?? {})) for (const s of list) out[s.key] = s.value
    return out
}
