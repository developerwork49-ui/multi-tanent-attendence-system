/**
 * A small, static picture of the attendance register for the home page
 * (fictional students). Built from real markup, not an image, so it stays
 * sharp and matches the product's look.
 */
const ROWS: [string, string, string][] = [
  ["Ali Raza", "2481", "PPAPPPPPPP"],
  ["Ayesha Khan", "2482", "PPPPPAPPPP"],
  ["Bilal Ahmed", "2483", "APPPPPPPAP"],
  ["Fatima Malik", "2484", "PPPPPPPPPP"],
  ["Hamza Siddiqui", "2485", "PPPAPPPPPP"],
  ["Sara Qureshi", "2486", "PPPPPPPAPP"],
];
const DAYS = [3, 4, 5, 6, 7, 10, 11, 12, 13, 14];

export function RegisterPreview() {
  return (
    <figure className="overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-pop" aria-label="Example of the attendance register">
      <figcaption className="flex items-center justify-between border-b border-zinc-200 bg-zinc-50 px-4 py-2.5 text-xs">
        <span className="font-medium text-zinc-950">Attendance register</span>
        <span className="text-zinc-500">Grade 5 – A · November</span>
      </figcaption>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-xs">
          <thead>
            <tr>
              <th scope="col" className="border-b border-r border-zinc-200 bg-zinc-50 px-3 py-2 text-left font-medium text-zinc-500">
                Student
              </th>
              <th scope="col" className="border-b border-r border-zinc-200 bg-zinc-50 px-2 py-2 text-left font-medium text-zinc-500">
                GR No.
              </th>
              {DAYS.map((d) => (
                <th key={d} scope="col" className="w-7 border-b border-r border-zinc-200 bg-zinc-50 py-2 text-center font-medium tabular-nums text-zinc-500 last:border-r-0">
                  {d}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([name, gr, marks]) => (
              <tr key={gr}>
                <th scope="row" className="whitespace-nowrap border-b border-r border-zinc-100 px-3 py-1.5 text-left font-medium text-zinc-950">
                  {name}
                </th>
                <td className="border-b border-r border-zinc-100 px-2 tabular-nums text-zinc-500">{gr}</td>
                {marks.split("").map((m, i) => (
                  <td
                    key={i}
                    className={`border-b border-r border-zinc-100 py-1.5 text-center font-semibold last:border-r-0 ${m === "A" ? "bg-red-50 text-red-600" : "text-emerald-700"}`}
                  >
                    {m}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
