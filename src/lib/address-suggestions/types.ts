export interface AddressSuggestion {
  placeId: string;
  label: string;
  primaryText: string;
  secondaryText: string;
}

export interface AddressSuggestionProvider {
  suggest(query: string): Promise<AddressSuggestion[]>;
}
