// Source of the install stub: the SDK build artifact @trackmaru/sdk/stub.json (contracts/sdk-api.md §1).
// code/integrity/version/bytes are taken from the artifact at build time; nothing is hand-written or hard-coded.
// If the artifact fails the shape check, STUB is null and the install screen shows "artifact not found".
import stubJson from '@trackmaru/sdk/stub.json';
import { parseStubArtifact, type StubArtifact } from './stub-artifact.ts';

export const STUB: StubArtifact | null = parseStubArtifact(stubJson);
