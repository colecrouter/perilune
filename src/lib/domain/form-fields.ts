/** Browser forms can only be trusted to contain named values. */
export type FormFields = Record<string, unknown>;

/** Kit rejects repeated names before this point. Nested and file fields are not strings. */
export const formField = (data: FormFields) => (name: string) => {
	const value = Object.hasOwn(data, name) ? data[name] : undefined;
	if (typeof value !== 'string') throw new Error(`Missing or invalid ${name}.`);
	return value;
};
