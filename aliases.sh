# Shortcuts to log from any folder. Load them with:  source <project folder>/aliases.sh
# Works in zsh and bash. Uses the project's virtual environment even if it is not active.
_albion="$(cd "$(dirname "${BASH_SOURCE[0]:-${(%):-%x}}")" && pwd)"
_albion_py="'$_albion/.venv/bin/python'"

alias ao="$_albion_py '$_albion/src/record.py' obs"        # ao "<zone>" <nickname> harvested --enc 2
alias az="$_albion_py '$_albion/src/record.py' zone"       # az "<zone>" <tier> <color>
alias as_="$_albion_py '$_albion/src/record.py' session"   # as_ start free --zone "<zone>"
alias ar="$_albion_py '$_albion/src/routes.py'"            # ar "<zone>" 60   (shadows the system's 'ar')
alias aa="$_albion_py '$_albion/src/analysis.py'"          # aa mammoths

unset _albion _albion_py
