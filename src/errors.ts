/** An expected failure. The CLI prints the message without a stack trace. */
export class OrcError extends Error {}

/** Wrong arguments. The CLI also prints the usage of the command. */
export class UsageError extends OrcError {}
