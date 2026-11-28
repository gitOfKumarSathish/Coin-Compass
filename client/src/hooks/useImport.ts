import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { invalidateMoney, queryClient } from "@/lib/queryClient";
import type { ImportBatch, ImportPreview, ImportResult } from "@/lib/types";

/**
 * Upload a CSV/XLSX file for parsing and review. Preview does not write any data.
 */
export function useImportFile() {
  return useMutation({
    mutationFn: async ({ file, password }: { file: File; password?: string }) =>
      (
        await api.post<ImportPreview>("/import/preview", file, {
          headers: {
            "Content-Type": file.type || "application/octet-stream",
            "X-Upload-Filename": file.name,
            "X-Client-Timezone": Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
            ...(password ? { "X-PDF-Password": password } : {}),
          },
        })
      ).data,
  });
}

export function useCommitImport() {
  return useMutation({
    mutationFn: async (preview: ImportPreview) =>
      (
        await api.post<ImportResult>("/import/commit", {
          fileName: preview.fileName,
          rows: preview.rows,
          total: preview.total,
          failed: preview.failed,
          recurringDuplicates: preview.recurringDuplicates,
          learnRules: preview.learnRules ?? [],
        })
      ).data,
    onSuccess: () => {
      invalidateMoney();
      queryClient.invalidateQueries({ queryKey: ["categories"] });
      queryClient.invalidateQueries({ queryKey: ["import-batches"] });
    },
  });
}

export function useImportBatches() {
  return useQuery({
    queryKey: ["import-batches"],
    queryFn: async () => (await api.get<ImportBatch[]>("/import/batches")).data,
  });
}

export function useRevertImportBatch() {
  return useMutation({
    mutationFn: async (id: string) =>
      (await api.post<{ ok: true; reverted: number }>(`/import/batches/${id}/revert`)).data,
    onSuccess: () => {
      invalidateMoney();
      queryClient.invalidateQueries({ queryKey: ["import-batches"] });
      queryClient.invalidateQueries({ queryKey: ["transactions", "deleted"] });
    },
  });
}

export function useRestoreImportBatch() {
  return useMutation({
    mutationFn: async (id: string) =>
      (await api.post<{ ok: true; restored: number }>(`/import/batches/${id}/restore`)).data,
    onSuccess: () => {
      invalidateMoney();
      queryClient.invalidateQueries({ queryKey: ["import-batches"] });
      queryClient.invalidateQueries({ queryKey: ["transactions", "deleted"] });
    },
  });
}
