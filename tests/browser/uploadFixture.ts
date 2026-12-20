/** Origin of `upload-fixture-server.mjs`, started by playwright.config.ts. */
export const uploadFixtureOrigin = "http://127.0.0.1:4175";

/** Uploads the fixture server has received, as "METHOD /path", across all tests. */
export async function uploadRequests(): Promise<string[]> {
  const response = await fetch(`${uploadFixtureOrigin}/uploads`);
  return (await response.json()) as string[];
}
