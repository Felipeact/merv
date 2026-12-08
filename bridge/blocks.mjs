/**
 * The block types of an MCP tool's answer, as constants, so a tool's result
 * is typed as the SDK expects ('text', not any string) where the Node code is
 * type-checked (tsconfig.bridge.json).
 */
export const TEXT = /** @type {const} */ ('text')
export const IMAGE = /** @type {const} */ ('image')
