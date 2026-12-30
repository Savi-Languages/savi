use super::*;
use async_trait::async_trait;

mod activity;
mod integrations;
mod learning;
mod saved_content;

use activity::activity_methods;
use integrations::integrations_methods;
use learning::learning_methods;
use saved_content::saved_content_methods;

// Assemble a single trait item so async_trait expands all methods together.
macro_rules! collect_store_methods {
    ([$next:ident $(, $remaining:ident)*] $($methods:tt)*) => {
        $next! {
            collect_store_methods [$($remaining),*] $($methods)*
        }
    };
    ([] $($methods:tt)*) => {
        #[async_trait]
        pub trait Store: Send + Sync {
            $($methods)*
        }
    };
}

collect_store_methods!([
    learning_methods,
    activity_methods,
    integrations_methods,
    saved_content_methods
]);
