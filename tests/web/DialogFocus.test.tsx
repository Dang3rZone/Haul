// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { Modal } from "../../web/src/FileActions";

afterEach(cleanup);

/** A button that opens a Modal with two buttons, the last closing it. */
function Opener() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      {open && (
        <Modal label="Dialog" onClose={() => setOpen(false)}>
          <button autoFocus>First</button>
          <button onClick={() => setOpen(false)}>Last</button>
        </Modal>
      )}
    </>
  );
}

const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey });

test("Tab stays inside an open dialog, and closing it gives focus back to the button that opened it", () => {
  render(<Opener />);
  const open = screen.getByRole("button", { name: "Open" });
  open.focus();
  fireEvent.click(open);
  const [first, last] = [screen.getByRole("button", { name: "First" }), screen.getByRole("button", { name: "Last" })];
  expect(document.activeElement).toBe(first);
  tab(true);
  expect(document.activeElement).toBe(last);
  tab();
  expect(document.activeElement).toBe(first);
  // Focus that slipped out of the dialog comes back on the next Tab.
  open.focus();
  tab();
  expect(document.activeElement).toBe(first);
  fireEvent.click(last);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(open);
});
