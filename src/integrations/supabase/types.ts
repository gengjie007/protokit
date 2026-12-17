export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      runner_jobs: {
        Row: {
          deployment_id: string
          project_id: string
          binding_id: string
          gitlab_origin: string
          gitlab_project_id: number
          branch: string
          state: string
          is_preview: boolean
          lease_id: string | null
          lease_until: string | null
        }
        Insert: never
        Update: never
        Relationships: []
      }
      deployment_files: {
        Row: {
          content_type: string
          deployment_id: string
          id: string
          path: string
          size: number
          storage_path: string
          user_id: string
        }
        Insert: {
          content_type?: string
          deployment_id: string
          id?: string
          path: string
          size?: number
          storage_path: string
          user_id: string
        }
        Update: {
          content_type?: string
          deployment_id?: string
          id?: string
          path?: string
          size?: number
          storage_path?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "deployment_files_deployment_id_fkey"
            columns: ["deployment_id"]
            isOneToOne: false
            referencedRelation: "deployments"
            referencedColumns: ["id"]
          },
        ]
      }
      deployments: {
        Row: {
          started_at: string | null
          finished_at: string | null
          repo_path: string | null
          logs_truncated: boolean
          source_repo: number | null
          source_branch: string | null
          runtime_state: string | null
          redeployed_from: number | null
          commit_message: string | null
          commit_sha: string | null
          created_at: string
          error_message: string | null
          file_count: number
          id: string
          pipeline_id: number | null
          project_id: string
          source: string
          status: string
          total_size: number
          triggered_by: string | null
          user_id: string
          version: number
        }
        Insert: {
          started_at?: string | null
          finished_at?: string | null
          repo_path?: string | null
          logs_truncated?: boolean
          source_repo?: number | null
          source_branch?: string | null
          runtime_state?: string | null
          redeployed_from?: number | null
          commit_message?: string | null
          commit_sha?: string | null
          created_at?: string
          error_message?: string | null
          file_count?: number
          id?: string
          pipeline_id?: number | null
          project_id: string
          source?: string
          status?: string
          total_size?: number
          triggered_by?: string | null
          user_id: string
          version: number
        }
        Update: {
          started_at?: string | null
          finished_at?: string | null
          repo_path?: string | null
          logs_truncated?: boolean
          source_repo?: number | null
          source_branch?: string | null
          runtime_state?: string | null
          redeployed_from?: number | null
          commit_message?: string | null
          commit_sha?: string | null
          created_at?: string
          error_message?: string | null
          file_count?: number
          id?: string
          pipeline_id?: number | null
          project_id?: string
          source?: string
          status?: string
          total_size?: number
          triggered_by?: string | null
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "deployments_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      gitlab_connections: {
        Row: {
          access_token_ciphertext: string
          created_at: string
          expires_at: string | null
          gitlab_user_id: number | null
          gitlab_username: string | null
          id: string
          instance_url: string
          refresh_token_ciphertext: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          access_token_ciphertext: string
          created_at?: string
          expires_at?: string | null
          gitlab_user_id?: number | null
          gitlab_username?: string | null
          id?: string
          instance_url: string
          refresh_token_ciphertext?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          access_token_ciphertext?: string
          created_at?: string
          expires_at?: string | null
          gitlab_user_id?: number | null
          gitlab_username?: string | null
          id?: string
          instance_url?: string
          refresh_token_ciphertext?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      gitlab_settings: {
        Row: {
          active_redirect_uri: string | null
          app_id: string | null
          app_secret_ciphertext: string | null
          callback_urls: string[]
          id: boolean
          instance_url: string | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          active_redirect_uri?: string | null
          app_id?: string | null
          app_secret_ciphertext?: string | null
          callback_urls?: string[]
          id?: boolean
          instance_url?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          active_redirect_uri?: string | null
          app_id?: string | null
          app_secret_ciphertext?: string | null
          callback_urls?: string[]
          id?: boolean
          instance_url?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      projects: {
        Row: {
          auto_ci: boolean
          build_dir: string
          ci_job_name: string | null
          created_at: string
          current_deployment_id: string | null
          gitlab_branch: string | null
          gitlab_path: string | null
          gitlab_project_id: number | null
          id: string
          name: string
          slug: string
          site_type: "static" | "fullstack"
          runner_binding_id: string | null
          runner_target_id: string | null
          source: string
          updated_at: string
          user_id: string
          webhook_id: number | null
          webhook_secret: string | null
        }
        Insert: {
          auto_ci?: boolean
          build_dir?: string
          ci_job_name?: string | null
          created_at?: string
          current_deployment_id?: string | null
          gitlab_branch?: string | null
          gitlab_path?: string | null
          gitlab_project_id?: number | null
          id?: string
          name: string
          slug: string
          site_type?: "static" | "fullstack"
          runner_binding_id?: string | null
          runner_target_id?: string | null
          source?: string
          updated_at?: string
          user_id: string
          webhook_id?: number | null
          webhook_secret?: string | null
        }
        Update: {
          auto_ci?: boolean
          build_dir?: string
          ci_job_name?: string | null
          created_at?: string
          current_deployment_id?: string | null
          gitlab_branch?: string | null
          gitlab_path?: string | null
          gitlab_project_id?: number | null
          id?: string
          name?: string
          slug?: string
          site_type?: "static" | "fullstack"
          runner_binding_id?: string | null
          runner_target_id?: string | null
          source?: string
          updated_at?: string
          user_id?: string
          webhook_id?: number | null
          webhook_secret?: string | null
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      deployment_detail: { Args: { p_id:string; p_after:number }; Returns: Json }
      zip_publish_stage: { Args: { p_id:string }; Returns: undefined }
      append_deployment_trace: { Args: { p_id:string; p_lease:string|null; p_events:Json }; Returns: undefined }
      runner_preview_sandbox: {
        Args: { p_id: string }
        Returns: string | null
      }
      enqueue_runner_job: {
        Args: {
          p_project: string
          p_binding: string
          p_origin: string
          p_sha: string
          p_message: string
          p_author: string
        }
        Returns: { deployment_id: string; version: number; status: string }[]
      }
      manage_deployment: {
        Args: { p_project: string; p_user: string; p_id: string; p_action: string; p_expected: string | null }
        Returns: Database["public"]["Tables"]["deployments"]["Row"]
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
    }
    Enums: {
      app_role: "admin" | "user"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "user"],
    },
  },
} as const
