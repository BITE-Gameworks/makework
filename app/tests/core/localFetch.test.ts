// Which servers count as nearby (core/localFetch.ts): the ones nobody else runs.
import { expect, it } from "vitest";
import { isNearby, isPrivate } from "../../src/core/localFetch";

it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.20", "100.101.102.103", "169.254.3.4", "::1", "fd12::1", "fe80::1"])(
  "takes %s for an address of a local network", (address) => expect(isPrivate(address)).toBe(true));

it.each(["8.8.8.8", "172.32.0.1", "192.169.1.1", "100.128.0.1", "2606:4700::1111"])(
  "doesn't take %s for one", (address) => expect(isPrivate(address)).toBe(false));

it.each(["http://localhost:11434", "http://127.0.0.1:1234/v1", "http://192.168.1.20:8080", "http://[::1]:8080", "http://box:8080", "https://box.local"])(
  "counts %s as nearby", (address) => expect(isNearby(address)).toBe(true));

it.each(["https://openrouter.ai/api/v1", "https://api.openai.com", "http://8.8.8.8:8080", "http://10.example.com", "https://[2606:4700::1111]", "", "box"])(
  "doesn't count %s as nearby", (address) => expect(isNearby(address)).toBe(false));
