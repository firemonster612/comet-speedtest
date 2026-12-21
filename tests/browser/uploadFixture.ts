/** Origin of `upload-fixture-server.mjs`, started by playwright.config.ts. */
export const uploadFixtureOrigin = "http://127.0.0.1:4175";

/** The same server over HTTPS with HTTP/1.1 only, on a self-signed certificate. */
export const tlsUploadFixtureOrigin = "https://127.0.0.1:4176";

/** Uploads the fixture server has received, as "METHOD /path", across all tests. */
export async function uploadRequests(): Promise<string[]> {
  const response = await fetch(`${uploadFixtureOrigin}/uploads`);
  return (await response.json()) as string[];
}
