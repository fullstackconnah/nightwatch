export const RCON_MAX_CHARS = 1000;
/** Four-byte characters would overrun the RCON packet well before the character cap. */
export const RCON_MAX_BYTES = 1400;

export const rconCommandError = (command: string): string | null =>
  command.length > RCON_MAX_CHARS || Buffer.byteLength(command, "utf8") > RCON_MAX_BYTES ? "command too long" : null;
