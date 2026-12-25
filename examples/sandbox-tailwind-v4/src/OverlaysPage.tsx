import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Closes when its input loses the focus, as most hand-written ones do. */
function Suggestions() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Input data-testid="suggestions" placeholder="Search" onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} />
      {open ? <ul className="rounded-md border p-3"><li><span data-testid="suggestions-item">Suggestion</span></li></ul> : null}
    </div>
  );
}

function SavedOnBlur() {
  const [saved, setSaved] = useState("nothing");
  return (
    <div>
      <Input data-testid="saved" placeholder="Name" onBlur={(event) => setSaved(event.target.value)} />
      <p data-testid="saved-value">{saved}</p>
    </div>
  );
}

export function OverlaysPage() {
  return (
    <main className="flex min-h-screen flex-col items-start gap-6 bg-background p-10">
      <h1 className="text-2xl font-semibold">Overlays</h1>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button data-testid="menu" variant="outline">Menu</Button></DropdownMenuTrigger>
        <DropdownMenuContent><DropdownMenuItem><span data-testid="menu-item">Menu item</span></DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
      <Select>
        <SelectTrigger data-testid="select" className="w-48"><SelectValue placeholder="Select" /></SelectTrigger>
        <SelectContent position="popper"><SelectItem value="one"><span data-testid="select-item">Select item</span></SelectItem></SelectContent>
      </Select>
      <Popover>
        <PopoverTrigger asChild><Button data-testid="popover" variant="outline">Popover</Button></PopoverTrigger>
        <PopoverContent><span data-testid="popover-item">Popover item</span></PopoverContent>
      </Popover>
      <Dialog>
        <DialogTrigger asChild><Button data-testid="dialog" variant="outline">Dialog</Button></DialogTrigger>
        <DialogContent>
          <DialogTitle><span data-testid="dialog-item">Dialog title</span></DialogTitle>
          <DialogDescription>Dialog description</DialogDescription>
        </DialogContent>
      </Dialog>
      <Combobox items={["React"]}>
        <ComboboxInput data-testid="combobox" placeholder="Combobox" />
        <ComboboxContent>
          <ComboboxList><ComboboxItem value="React"><span data-testid="combobox-item">React</span></ComboboxItem></ComboboxList>
        </ComboboxContent>
      </Combobox>
      <HoverCard openDelay={0} closeDelay={0}>
        <HoverCardTrigger asChild><Button data-testid="hover-card" variant="outline">Hover card</Button></HoverCardTrigger>
        <HoverCardContent><span data-testid="hover-card-item">Hover card item</span></HoverCardContent>
      </HoverCard>
      <Suggestions />
      <SavedOnBlur />
    </main>
  );
}
