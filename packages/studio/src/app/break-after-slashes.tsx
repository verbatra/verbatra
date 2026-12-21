import type { ReactNode } from "react";
import { Fragment } from "react";

export function breakAfterSlashes(path: string): ReactNode {
  return path.split("/").map((part, index, parts) => (
    <Fragment key={index}>
      {part}
      {index < parts.length - 1 ? (
        <>
          /<wbr />
        </>
      ) : null}
    </Fragment>
  ));
}
