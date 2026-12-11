import Foundation

extension DappRequestSink {
    /// `json` re-indented one value per line: it is never parsed, so no number or key order can
    /// change between what is shown and what is signed. String contents are copied verbatim; only
    /// whitespace outside strings moves. It walks Unicode scalars, not `Character`s: a combining
    /// mark after a quote would otherwise fuse with it and desync the string tracking.
    nonisolated static func indented(_ json: String) -> String {
        var out = String.UnicodeScalarView(), depth = 0, inString = false, escaped = false
        func newline() { out.append(contentsOf: ("\n" + String(repeating: "  ", count: depth)).unicodeScalars) }
        for char in json.unicodeScalars {
            if inString {
                out.append(char)
                if escaped {
                    escaped = false
                } else if char == "\\" {
                    escaped = true
                } else if char == "\"" {
                    inString = false
                }
                continue
            }
            switch char {
            case "\"":
                inString = true
                out.append(char)

            case "{", "[":
                depth += 1
                out.append(char)
                newline()

            case "}", "]":
                depth -= 1
                newline()
                out.append(char)

            case ",":
                out.append(char)
                newline()

            case ":":
                out.append(contentsOf: ": ".unicodeScalars)

            case " ", "\n", "\r", "\t":
                break

            default:
                out.append(char)
            }
        }
        return String(out)
    }
}
