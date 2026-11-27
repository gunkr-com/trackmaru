// SDK version sent as IngestBatch.sdk. build.mjs defines __TM_SDK_VERSION__ from package.json.
declare const __TM_SDK_VERSION__: string | undefined;

export const SDK_VERSION: string = typeof __TM_SDK_VERSION__ === 'string' ? __TM_SDK_VERSION__ : '0.0.0-dev';
