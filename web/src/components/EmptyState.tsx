export function EmptyState({ message }: { message: string }) {
  return (
    <div className="grid min-h-32 place-items-center px-4 py-8 text-center text-sm text-muted-foreground">
      {message}
    </div>
  );
}
