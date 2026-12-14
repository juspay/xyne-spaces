import { describe, expect, it } from "vitest";
import { PeopleDirectory, normalizeName } from "../src/connectors/people-resolve.js";

// Real accounts from the call exports (ids shortened).
function directory() {
  const d = new PeopleDirectory();
  const add = (id: string, name: string, email: string, times = 1) => {
    for (let i = 0; i < times; i++) d.add({ id, name, email });
  };
  add("shubham", "Shubham", "shubham.dhamija@juspay.in", 42);
  add("shubham-old", "deactivated bug", "shubham.dhamija2@juspay.in", 6);
  add("utkarsh-p", "Utkarsh", "utkarsh.pandey@juspay.in", 10);
  add("utkarsh-ny", "Utkarsh", "utkarsh.pandey@nammayatri.in", 2);
  add("utkarsh-kp", "Utkarsh Kumar Pandey", "utkarsh.pandey.002@juspay.in", 2);
  add("utkarsh-s", "Utkarsh Singh", "utkarsh.singh@juspay.in", 9);
  add("neeraj-1", "Sai Neeraj Chimbili", "neeraj.chimbili@juspay.in", 6);
  add("neeraj-2", "Sai Neeraj Chimbili", "Neeraj.chimbili@juspay.in", 5);
  add("venkatesan", "Venkatesan S", "venkatesan.s@juspay.in", 30);
  add("harsharanga", "Harsharanga Ramappa Patil", "harsharanga@juspay.in", 20);
  add("shivral", "Shivral ᓚᘏᗢ", "shivral.somani@juspay.in", 20);
  add("ameer", "Ameer", "ameer.noufil@juspay.in", 10);
  add("sameer", "Sameer Agrawal", "sameer.agrawal@juspay.in");
  add("radhey", "Radheshree", "radheyshree.agrawal@juspay.in", 8);
  add("rushikesh", "Rushikesh Rajendra Wabale", "rushikesh.wabale@juspay.in", 3);
  add("hrushikesh", "Hrushikesh Sidhi Deekonda", "hrushikesh.deekonda@juspay.in");
  add("mohan", "Mohan", "mohankumar.malapureddy@juspay.in", 15);
  add("sai-theja", "Sai Theja", "saitheja.k@juspay.in");
  add("sai-kishore", "Sai Kishore", "sai.kishore@juspay.in", 3);
  add("sai-k", "Sai", "sai.karavalla@juspay.in", 9);
  add("krishna", "Krishna", "krishan.saini@juspay.in", 5);
  add("suryansh", "Suryansh", "suryansh.s@juspay.in", 12);
  d.finish();
  return d;
}

describe("PeopleDirectory", () => {
  it("merges accounts that are one person, and only those", () => {
    const d = directory();
    expect(d.canonicalId("shubham-old")).toBe("shubham");
    expect(d.canonicalId("utkarsh-ny")).toBe("utkarsh-p");
    expect(d.canonicalId("neeraj-2")).toBe("neeraj-1");
    // .002 on an active account with another name is a second person with the same name
    expect(d.canonicalId("utkarsh-kp")).toBe("utkarsh-kp");
    expect(d.canonicalId("utkarsh-s")).toBe("utkarsh-s");
    expect(d.merges.map((m) => m.reason)).toEqual(
      expect.arrayContaining([expect.stringContaining("deactivated duplicate"), expect.stringContaining("same email"), expect.stringContaining("same email name")]),
    );
    expect(d.merges).toHaveLength(3);
  });

  it("resolves speech-to-text speaker names to the right person", () => {
    const d = directory();
    const r = (name: string, invitees: string[] = []) => d.resolve(name, invitees).id;
    expect(r("Venkatesan Sivasubramanian")).toBe("venkatesan");
    expect(r("Venkatesan S {HOST}")).toBe("venkatesan");
    expect(r("Harsharanga Patil")).toBe("harsharanga");
    expect(r("Shivral Somani")).toBe("shivral");
    expect(r("Shubham Dhamija")).toBe("shubham");
    expect(r("Mohamed Ameer Noufil N")).toBe("ameer");
    expect(r("Radheyshree")).toBe("radhey");
    expect(r("Rushi Wabale")).toBe("rushikesh");
    expect(r("Mohan Kumar Malapureddy")).toBe("mohan");
    expect(r("Mohankumar Malapureddy")).toBe("mohan");
    expect(r("Sai Theja K")).toBe("sai-theja");
    expect(r("Krishan Saini")).toBe("krishna");
    expect(r("Suryansh Srivastava")).toBe("suryansh");
    expect(r("ANURAG DWIVEDI")).toBeNull();
    // the "S" of "Venkatesan S" must not stand in for a whole other name
    expect(r("Sourish Mukherjee")).toBeNull();
    expect(r("Sahil Khan")).toBeNull();
  });

  it("never guesses: an ambiguous name is decided by the call's invitees or left out", () => {
    const d = directory();
    // "Utkarsh" alone is the display name of one account only (utkarsh.pandey)
    expect(d.resolve("Utkarsh").id).toBe("utkarsh-p");
    // "Sai K" fits Sai Karavalla, Sai Kishore and Sai Theja K
    expect(d.resolve("Sai K").id).toBeNull();
    expect(d.resolve("Sai K").how).toBe("ambiguous");
    expect(d.resolve("Sai K", ["sai-kishore", "venkatesan"]).id).toBe("sai-kishore");
    expect(d.resolve("Utkarsh Pandey").id).toBe("utkarsh-p");
    expect(d.resolve("sttbv_pub_0").how).toBe("bot");
    expect(d.resolve("Xyne Automatic").how).toBe("bot");
  });

  it("normalizes names to plain letters and digits", () => {
    expect(normalizeName("Shivral ᓚᘏᗢ")).toBe("shivral");
    expect(normalizeName("Venkatesan S {HOST}")).toBe("venkatesan s");
    expect(normalizeName("Sumant 月")).toBe("sumant");
  });
});
