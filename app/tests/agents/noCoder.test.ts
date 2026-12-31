// What an agent gets while no Coder runs on this computer.
import { expect, it, vi } from "vitest";
import { offerConnector } from "../../src/agents/connector";
import { requestCoder, setServedCoders } from "../../src/agents/coderAccess";

const connector = vi.hoisted(() => ({ onRequest: vi.fn(), serve: vi.fn(async () => {}), refresh: vi.fn(async () => {}), stop: vi.fn(async () => {}) }));
vi.mock("../../src/core/desktop", () => ({ desktop: { connector } }));

it("offers only the tool that asks for a Coder", async () => {
  offerConnector("w");
  const request = connector.onRequest.mock.calls[0][0];
  expect((await request("w", "list", { params: {} })).tools.map((t: { name: string }) => t.name)).toEqual(["coder_request"]);
  expect(await request("w", "call", { params: { name: "tasks_read" } })).toMatchObject({ isError: true });
  await expect(request("w", "list", { coderId: 7 })).rejects.toThrow(/stopped/);
});

it("answers at once when a Coder runs already", async () => {
  setServedCoders("w", [7]);
  expect(await requestCoder("w", () => {})).toContain("Refresh the tool list");
});
