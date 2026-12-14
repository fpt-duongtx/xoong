import type { components } from './.xoong/api';

export type Failure = components['schemas']['ErrorResponse'];
export type Same = components["schemas"]["ErrorResponse"];
// ErrorResponse of my own stays: type ErrorResponse = { text: string };
type ErrorResponse = { text: string };

export function fields(error: any) {
  return error.fields ?? {};
}
