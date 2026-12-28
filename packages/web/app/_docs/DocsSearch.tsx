"use client";

import { useFetchSearch } from "fumadocs-core/search/client";
import {
  SearchDialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
} from "fumadocs-ui/components/dialog/search";
import type { SharedProps } from "fumadocs-ui/contexts/search";

/** The library's search, with its own class so the dialog can wear the dark stage colours. */
export function DocsSearch(props: SharedProps) {
  const search = useFetchSearch({});
  return (
    <SearchDialog {...search} {...props}>
      <SearchDialogOverlay className="dx-search-overlay" />
      <SearchDialogContent className="dx-search">
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList />
      </SearchDialogContent>
    </SearchDialog>
  );
}
