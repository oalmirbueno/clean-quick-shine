import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { CheckCircle2, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { validatePassword } from "@/lib/passwordValidation";
import { AuthLayout } from "@/components/auth/AuthLayout";
import { PasswordField } from "@/components/auth/PasswordField";
import { PasswordStrengthMeter } from "@/components/auth/PasswordStrengthMeter";
import { PrimaryButton } from "@/components/ui/PrimaryButton";

export default function ResetPassword() {
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let mounted = true;
    (async () => {
      // O link do e-mail pode chegar de três jeitos (endereço com token_hash,
      // com access_token ou com code) e pode abrir no navegador ou dentro do
      // app. A página resolve os três, em vez de depender de o app já ter
      // lido o link quando abriu.
      const busca = new URLSearchParams(window.location.search);
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      const pega = (k: string) => busca.get(k) || hash.get(k);
      let falhou = !!pega("error") || !!pega("error_code");

      try {
        if (!falhou && pega("token_hash")) {
          const { error } = await supabase.auth.verifyOtp({ token_hash: pega("token_hash")!, type: "recovery" });
          falhou = !!error;
        } else if (!falhou && pega("access_token") && pega("refresh_token")) {
          const { error } = await supabase.auth.setSession({
            access_token: pega("access_token")!,
            refresh_token: pega("refresh_token")!,
          });
          falhou = !!error;
        } else if (!falhou && pega("code")) {
          const { error } = await supabase.auth.exchangeCodeForSession(pega("code")!);
          falhou = !!error;
        }
      } catch {
        falhou = true;
      }

      const { data: { session } } = await supabase.auth.getSession();
      if (!mounted) return;
      if (!session) {
        toast.error(
          falhou
            ? "Este link já foi usado ou venceu. Peça um novo e abra o e-mail mais recente."
            : "Link inválido ou expirado. Solicite um novo.",
          { duration: 8000 },
        );
        navigate("/forgot-password", { replace: true });
        return;
      }
      // tira o token do endereço para não ficar no histórico
      window.history.replaceState(null, "", "/reset-password");
      setChecking(false);
    })();
    return () => {
      mounted = false;
    };
  }, [navigate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const pwdError = validatePassword(password);
    if (pwdError) return toast.error(pwdError);
    if (password !== confirmPassword) return toast.error("As senhas não coincidem");

    setLoading(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) return toast.error(error.message);

      setSuccess(true);
      toast.success("Senha atualizada com sucesso!");
      await supabase.auth.signOut();
    } catch (err) {
      console.error("Reset password error:", err);
      toast.error("Erro ao redefinir senha.");
    } finally {
      setLoading(false);
    }
  };

  if (checking) {
    return (
      <AuthLayout hideMarketing showTrust={false}>
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <Loader2 className="w-7 h-7 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">Abrindo o seu link de nova senha…</p>
        </div>
      </AuthLayout>
    );
  }

  if (success) {
    return (
      <AuthLayout hideMarketing showTrust={false}>
        <div className="text-center">
          <div className="w-16 h-16 mx-auto mb-5 rounded-full bg-success/10 flex items-center justify-center">
            <CheckCircle2 className="w-8 h-8 text-success" />
          </div>
          <h1 className="text-2xl font-bold text-foreground mb-2">
            Senha atualizada!
          </h1>
          <p className="text-sm text-muted-foreground">
            Agora você pode entrar com sua nova senha.
          </p>
        </div>
        <PrimaryButton
          fullWidth
          size="lg"
          className="mt-6"
          onClick={() => navigate("/login")}
        >
          Ir para o login
        </PrimaryButton>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      hideMarketing
      showTrust={false}
      eyebrow="Recuperação"
      title="Crie uma nova senha"
      subtitle="Use uma senha forte que você lembre."
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="space-y-2">
          <PasswordField
            label="Nova senha"
            autoComplete="new-password"
            placeholder="Mínimo 8 caracteres"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <PasswordStrengthMeter password={password} />
        </div>

        <PasswordField
          label="Confirmar nova senha"
          autoComplete="new-password"
          placeholder="Repita a senha"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          required
          error={
            confirmPassword && confirmPassword !== password
              ? "As senhas não coincidem"
              : undefined
          }
        />

        <PrimaryButton
          type="submit"
          fullWidth
          size="lg"
          loading={loading}
          disabled={!password || password !== confirmPassword}
        >
          Redefinir senha
        </PrimaryButton>
      </form>
    </AuthLayout>
  );
}
