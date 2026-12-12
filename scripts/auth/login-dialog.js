import { login, logout, isLoggedIn, getEmail } from "./cognito-auth.js";
import { NpciDialog } from "../npci-dialog.js";
import { renderNpciTemplateSync } from "../npci-templates.js";

export class CompconLoginDialog extends NpciDialog
{
    constructor(onSuccess)
    {
        const loggedIn = isLoggedIn();
        const currentEmail = getEmail();

        const content = renderNpciTemplateSync("auth/login.html", { loggedIn, email: currentEmail });

        const buttons = {
            signin: {
                icon: '<i class="fas fa-sign-in-alt"></i>',
                label: loggedIn ? "Re-Sign In" : "Sign In",
                callback: () => {} // listener overrides so dialog stays open on error
            }
        };
        if (loggedIn)
        {
            buttons.signout = {
                icon: '<i class="fas fa-sign-out-alt"></i>',
                label: "Sign Out",
                callback: async () =>
                {
                    await logout();
                    ui.notifications.info("Signed out of Comp/Con");
                    if (typeof onSuccess === "function")
                        onSuccess(false);
                }
            };
        }
        buttons.cancel = {
            icon: '<i class="fas fa-times"></i>',
            label: "Cancel"
        };

        super({
            title: "Comp/Con Sign In",
            content,
            buttons,
            default: "signin",
            close: () => {}
        }, {
            width: 420,
            height: "auto",
            classes: ["compcon-login-dialog", "lancer-dialog-base", "lancer-no-title"]
        });

        this._onSuccess = onSuccess;
    }

    async _onRender(context, options)
    {
        await super._onRender(context, options);
        this.activateListeners($(this.element.querySelector('.window-content').children));
    }

    activateListeners(html)
    {
        const $err = html.find('#compcon-login-error');
        const $email = html.find('#compcon-email');
        const $password = html.find('#compcon-password');
        const $signin = $(this.element).find('button[data-button="signin"]');

        html.find('input').on('keydown', (event) =>
        {
            if (event.key === 'Enter')
            {
                event.preventDefault();
                event.stopPropagation();
                $signin.trigger('click');
            }
        });

        $signin.off('click').on('click', async () =>
        {
            const email = String($email.val() || '').trim();
            const password = String($password.val() || '');
            if (!email || !password)
            {
                $err.text("Email and password are required.");
                return;
            }
            $err.text("");
            $signin.prop('disabled', true).text("Signing in...");
            try
            {
                await login(email, password);
                ui.notifications.info(`Signed in to Comp/Con as ${email}`);
                this.close();
                if (typeof this._onSuccess === "function")
                    this._onSuccess(true);
            }
            catch (e)
            {
                console.warn("lancer-npc-import | sign-in | failed", e);
                const msg = _humanizeCognitoError(e);
                $err.text(msg);
                $signin.prop('disabled', false).html('<i class="fas fa-sign-in-alt"></i> Sign In');
            }
        });

        setTimeout(() => $password[0]?.focus(), 50);
    }
}

function _humanizeCognitoError(err)
{
    const type = err?.cognitoType || "";
    if (type.includes("NotAuthorizedException"))
        return "Incorrect email or password.";
    if (type.includes("UserNotFoundException"))
        return "No Comp/Con account found for that email.";
    if (type.includes("UserNotConfirmedException"))
        return "Account email not confirmed. Check your inbox.";
    if (type.includes("PasswordResetRequiredException"))
        return "Password reset required. Visit compcon.app to reset.";
    if (type.includes("TooManyRequestsException") || type.includes("LimitExceededException"))
        return "Too many sign-in attempts. Wait a few minutes.";
    return err?.message || "Sign-in failed.";
}
