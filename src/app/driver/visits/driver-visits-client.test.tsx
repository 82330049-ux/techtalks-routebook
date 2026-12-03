
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DriverVisitsClient } from "./driver-visits-client";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});


const visitsResponse = {
  success: true,
  data: {
    vanDay: {
      id: "11111111-1111-4111-8111-111111111111",
      vanCode: "VAN-01",
      businessDate: "2026-11-22",
      state: "OPEN",
      revision: 1,
    },
    visits: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        position: 1,
        customer: {
          id: "33333333-3333-4333-8333-333333333333",
          name: "Cedar Market",
          location: "Beirut",
        },
        invoice: null,
      },
    ],
  },
};

const emptyVisitsResponse = {
  success: true,
  data: {
    vanDay: null,
    visits: [],
  },
};

const stockResponse = {
  success: true,
  data: {
    vanDay: {
      id: "11111111-1111-4111-8111-111111111111",
      vanCode: "VAN-01",
      businessDate: "2026-11-22",
      state: "OPEN",
      revision: 1,
    },
    stock: [
      {
        product: {
          id: "44444444-4444-4444-8444-444444444444",
          name: "Water",
          unit: "bottle",
          unitPriceCents: 150,
        },
        openingQuantity: 100,
        availableQuantity: 100,
      },
    ],
  },
};

const emptyStockResponse = {
  success: true,
  data: {
    vanDay: null,
    stock: [],
  },
};

describe("DriverVisitsClient", () => {
  it("renders the assigned visits and invoice status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);

        if (url.includes("/api/driver/stock")) {
          return Response.json(stockResponse);
        }

        return Response.json(visitsResponse);
      }),
    );

    render(<DriverVisitsClient />);

    expect(
      await screen.findByRole("heading", { name: "Assigned visits" }),
    ).toBeInTheDocument();

    expect(screen.getByText("Cedar Market")).toBeInTheDocument();
    expect(screen.getByText("Beirut")).toBeInTheDocument();
    expect(screen.getByText("Not invoiced")).toBeInTheDocument();
  });

  it("shows a clear empty state when the driver has no open van day", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);

        if (url.includes("/api/driver/stock")) {
          return Response.json(emptyStockResponse);
        }

        return Response.json(emptyVisitsResponse);
      }),
    );

    render(<DriverVisitsClient />);

    expect(
      await screen.findByText("No open van day is currently assigned to you."),
    ).toBeInTheDocument();
  });

  it("shows an error and retries rather than displaying an empty list", async () => {
    let visitsRequestCount = 0;

    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (url.includes("/api/driver/stock")) {
        return Response.json(stockResponse);
      }

      visitsRequestCount += 1;

      if (visitsRequestCount === 1) {
        return Response.json(
          { error: { code: "DATABASE_UNAVAILABLE" } },
          { status: 503 },
        );
      }

      return Response.json(emptyVisitsResponse);
    });

    vi.stubGlobal("fetch", fetcher);

    render(<DriverVisitsClient />);

    expect(await screen.findByText("Could not load driver data")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(visitsRequestCount).toBe(2);
    });

    expect(
      await screen.findByText("No open van day is currently assigned to you."),
    ).toBeInTheDocument();
  });
});


const invoicedVisitsResponse = (paidCents: string, balanceCents: string, version: number) => ({
  success: true,
  data: {
    vanDay: visitsResponse.data.vanDay,
    visits: [{
      ...visitsResponse.data.visits[0],
      invoice: {
        id: "55555555-5555-4555-8555-555555555555",
        number: "101",
        version,
        totalCents: "4000",
        paidCents,
        balanceCents,
      },
    }],
  },
});

describe("driver invoice payments", () => {
  it("records a partial payment and refreshes the outstanding balance", async () => {
    let visitsRequestCount = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/driver/stock") return Response.json(stockResponse);
      if (url === "/api/driver/visits") {
        visitsRequestCount += 1;
        return Response.json(
          visitsRequestCount === 1
            ? invoicedVisitsResponse("0", "4000", 1)
            : invoicedVisitsResponse("2500", "1500", 2),
        );
      }
      if (url === "/api/csrf") return Response.json({ token: "csrf-token" });
      if (url.endsWith("/payments")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({
          amountCents: "2500",
          expectedInvoiceVersion: 1,
        });
        expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("csrf-token");
        expect(new Headers(init?.headers).get("Idempotency-Key")).toMatch(
          /^[0-9a-f-]{36}$/i,
        );
        return Response.json({
          success: true,
          data: {
            paymentId: "66666666-6666-4666-8666-666666666666",
            amountCents: "2500",
            invoiceVersion: 2,
            totalPaidCents: "2500",
            balanceCents: "1500",
          },
        }, { status: 201 });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("crypto", { randomUUID: () => "77777777-7777-4777-8777-777777777777" });

    render(<DriverVisitsClient />);

    expect(await screen.findByText("Balance: $40.00")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Payment amount (USD)"), {
      target: { value: "25.00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record payment" }));

    expect(await screen.findByText("Payment confirmed successfully.")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("Balance: $15.00")).toBeInTheDocument();
    });
    expect(fetcher).toHaveBeenCalledWith(
      "/api/invoices/55555555-5555-4555-8555-555555555555/payments",
      expect.objectContaining({ method: "POST" }),
    );
    expect(localStorage.getItem("routebook:pending-payment:55555555-5555-4555-8555-555555555555")).toBeNull();
  });
      it("marks an invoice fully paid when the driver collects the exact balance", async () => {
    let visitsRequestCount = 0;

    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);

      if (url === "/api/driver/stock") {
        return Response.json(stockResponse);
      }

      if (url === "/api/driver/visits") {
        visitsRequestCount += 1;
        return Response.json(
          visitsRequestCount === 1
            ? invoicedVisitsResponse("0", "4000", 1)
            : invoicedVisitsResponse("4000", "0", 2),
        );
      }

      if (url === "/api/csrf") {
        return Response.json({ token: "csrf-token" });
      }

      if (url.endsWith("/payments")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({
          amountCents: "4000",
          expectedInvoiceVersion: 1,
        });

        return Response.json(
          {
            success: true,
            data: {
              paymentId: "99999999-9999-4999-8999-999999999999",
              amountCents: "4000",
              invoiceVersion: 2,
              totalPaidCents: "4000",
              balanceCents: "0",
            },
          },
          { status: 201 },
        );
      }

      throw new Error(`Unexpected request: ${url}`);
    });
});
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("crypto", { randomUUID: () => "99999999-9999-4999-8999-999999999999" });

    render(<DriverVisitsClient />);

    expect(await screen.findByText("Balance: $40.00")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Payment amount (USD)"), {
      target: { value: "40.00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record payment" }));

    expect(await screen.findByText("Payment confirmed successfully.")).toBeInTheDocument();
    expect(await screen.findByText("Invoice fully paid")).toBeInTheDocument();
  });

  it("rejects a payment above the balance before making a network request", async () => {
    let visitsRequestCount = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/driver/stock") return Response.json(stockResponse);
if (url === "/api/driver/visits") {
  visitsRequestCount += 1;
  return Response.json(
    visitsRequestCount === 1
      ? invoicedVisitsResponse("0", "4000", 1)
      : invoicedVisitsResponse("4000", "0", 2),
  );
}
      if (url === "/api/csrf") return Response.json({ token: "csrf-token" });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetcher);

    render(<DriverVisitsClient />);

    expect(await screen.findByText("Balance: $40.00")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Payment amount (USD)"), {
      target: { value: "40.01" },
    });

    const form = screen.getByRole("button", { name: "Record payment" }).closest("form");
    fireEvent.submit(form!);

    expect(await screen.findByText("Payment cannot exceed the outstanding balance.")).toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalledWith("/api/csrf", expect.anything());
  });
});
