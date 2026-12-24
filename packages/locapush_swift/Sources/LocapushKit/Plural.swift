import Foundation

private let categoryNames: [Character: String] = [
  "z": "zero", "o": "one", "t": "two", "f": "few", "m": "many", "x": "other",
]

/// The CLDR plural category of an integer count in `locale`, from the generated `pluralTable`.
/// A locale the table does not know gets the two-form default, as `pluralCategories` does.
func pluralCategory(_ count: Int, locale: String) -> String {
  let n = Int(count.magnitude)
  guard let (row, million) = fallbackChain(locale, sourceLocale: nil).lazy
    .compactMap({ pluralTable[$0] }).first
  else { return n == 1 ? "one" : "other" }
  let letters = Array(row)
  let letter: Character =
    n < 200 ? letters[n] : n % 1_000_000 == 0 ? Character(million) : letters[100 + n % 100]
  return categoryNames[letter] ?? "other"
}
