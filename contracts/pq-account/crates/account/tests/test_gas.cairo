//! Validation cost against the 100M L2-gas `__validate__` cap, for each scheme and mode,
//! with SLH-DSA at the costliest of 300 sampled signatures.

use bramble_pq_account::interface::{
    MODE_HYBRID, MODE_PQ_ONLY, SCHEME_FALCON_512, SCHEME_SLH_DSA_BLAKE2S_128S,
};
use core::testing::get_available_gas;
use openzeppelin_interfaces::accounts::ISRC6DispatcherTrait;
use starknet::ContractAddress;
use crate::fixtures;
use crate::utils::{
    deploy_fresh, deploy_hybrid_slh, hybrid_falcon_tx_signature, hybrid_signature,
    pq_only_signature, set_tx, src6, stark_key,
};

const VALIDATE_MAX_L2_GAS: u128 = 100_000_000;

/// L2 gas used by one `__validate__` call under `signature` over `hash`.
fn validate_gas(account: ContractAddress, hash: felt252, signature: Array<felt252>) -> u128 {
    set_tx(hash, signature.span());
    let before = get_available_gas();
    assert_eq!(src6(account).__validate__(array![]), starknet::VALIDATED);
    let used = before - get_available_gas();
    assert!(used < VALIDATE_MAX_L2_GAS, "validate used {} L2 gas", used);
    used
}

#[test]
fn test_gas_hybrid_slh_worst_case() {
    let account = deploy_hybrid_slh();
    let signature = hybrid_signature(
        SCHEME_SLH_DSA_BLAKE2S_128S, stark_key(), fixtures::WORST_TX_HASH, fixtures::slh_a_worst(),
    );
    println!("hybrid SLH-DSA (worst sampled): {}", validate_gas(account, fixtures::WORST_TX_HASH, signature));
}

#[test]
fn test_gas_pq_only_slh_worst_case() {
    let account = deploy_fresh(0, SCHEME_SLH_DSA_BLAKE2S_128S, MODE_PQ_ONLY, fixtures::slh_a_public_key());
    let signature = pq_only_signature(SCHEME_SLH_DSA_BLAKE2S_128S, fixtures::slh_a_worst());
    println!("PQ-only SLH-DSA (worst sampled): {}", validate_gas(account, fixtures::WORST_TX_HASH, signature));
}

#[test]
fn test_gas_hybrid_falcon() {
    let account = deploy_fresh(
        stark_key().public_key, SCHEME_FALCON_512, MODE_HYBRID, fixtures::falcon_public_key(),
    );
    println!("hybrid Falcon-512: {}", validate_gas(account, fixtures::TX_HASH, hybrid_falcon_tx_signature()));
}

#[test]
fn test_gas_pq_only_falcon() {
    let account = deploy_fresh(0, SCHEME_FALCON_512, MODE_PQ_ONLY, fixtures::falcon_public_key());
    let signature = pq_only_signature(SCHEME_FALCON_512, fixtures::falcon_tx());
    println!("PQ-only Falcon-512: {}", validate_gas(account, fixtures::TX_HASH, signature));
}

// Public BIP-39 test vector ("abandon" x 11 + "about"), account index 0,
// Krusty WASM 4.1.0 pqPublicKey/signPqHash, scheme 2, hash 0x7a3b.
#[test]
fn test_gas_hybrid_falcon_krusty() {
    let hash = 0x7a3b;
    let key = array![
        0x435842a66ee12cb16b4ecf67ef2a2c001cc34f30811de10d33d4d611d9b0735,
        0x172eaeef73a110d2a78439bc5abfea802873cbd770fed61561782d7676d4f20,
        0x17f3ce4a2976555ddda7c5933dbacda03667637375087bc4d0c574bf408bcf1,
        0x818ed92f48940fb836acb05170d16802cddd3d75087d36dd0acf6d031e4f91,
        0x328525078dcd88f081d0b9fea89fea501483c2358d5f95e645a1de11c8711c6,
        0x405d9158d70429515c3249a5237e9b101e2dfda42e849865ad33f5d8a96220a,
        0x1610b33b30a1fcef50cfda71fe55806023e35227b928f674195612037d5efb3,
        0x812b4580701e0a047496534884b3a102e7192736198e7a75335c0c5e836d5c,
        0x4a11ef5c301d52d83acf5d75203d1ac0110f0b83b72e0eb3f7aedebcfc42a45,
        0x135d86eec65f955b2eaa80bccb8133000d46cc522c95fd3e6501230fb74c44,
        0x158f884dd80d4ed907056a381e9af6d04cf05c571a8f2d84e0eac6088ad023b,
        0x34d7e857c6400947ac9f46e277d23da0365b798872aa5c7c9ef4b0d12781f60,
        0x34490285df0cf14aedc1effc4d7e01a015cbdc5f564837aef6d17cf691dd35f,
        0x1b1c72cd0507958440b2e1477e0d76e007fe007060bcfc3876174d769b387de,
        0xf3a972017f8797571d0afb784ae4ef03acbf3fd3d82653101ee3772c62481a,
        0x405c7bbdc4a94591741c27bb00c8bc029d22b09c762a549a6854ab992d6d13,
        0x1663f803cdb3650873b271f7c0dba47007497c5bf32a844036d4f8b564f9883,
        0x15dc23d9075a9d51a01f6874e475ba8034fd6c798aae892b33a4de29995f00e,
        0x2fa82d37b4f22d703975b59cf85e39002716fbb2e1981e09b9d250876f51597,
        0x1765ab324e9d660f38663bf18d4a13c03aa6d5bd1257770759e48265f21ddb1,
        0x13f287e10d99350ae0ba49febedb4cc0018f97b78c0521b55ae6377cd29747d,
        0x29ce32de06fbff89d8a88e5cfb4afd009ed4ff066474432cbfc0bbf76fbf04,
        0x1453886feeee8561983eaa16d9bfe0701ed7ec2e1cf5f8f62194e155678161f,
        0x22c29fa0826f06d55b8b593bec6f22035a868c38ee623e6d4a52d6178c918d,
        0x401f903025663535deddf96acff97903e3b5e9f3d87b4d17c0eb2470e111f9,
        0x37c03475b7f40a97bee3ca2797a577a0169c8191addbb45d9bee98a894922dd,
        0x46477f37077de2c6ccdce1a83b91bbd03690d42953b605ed45b45dcdd7387f5,
        0x3cde30ce2f9ac5550459f4ae85927d601f43ceafaebf3792edfcad86f04e648,
        0x4ea1e2180b06865051a44b4da85,
    ];
    let signature = array![
        0x4cc2ed781be5e419ddbb6303302de6204c5ac2fdb07dfa1ff45f1beffe0711b,
        0x4b108e7f5539ccf3c27f7014037fec404c592538b3c2b4b90bdea76c370cee0,
        0x883e13fc12ab473ea8cc010f71f4500014cadd6c19d1d0e219a995c021fef,
        0x4680ec9474461caa7722828bfa1d604b356af0eff8ff81c94f25e42abcc8b,
        0x4cd3021ecd53a632552f7f7fcea610d04ccaf5640dbf3855e10918152ca3e29,
        0x4c1771af1c1dc6d23ecfd6130fdff9104bc742c9de391b149036d2b0a584e3a,
        0x153c8c129a461ddb9687cf5695b01804c8fa732a74eb3770ce85e494744fae,
        0x1cdb18a563e68841276173e37d93d6002175597e2662f926cd751dd2c9fe1f,
        0x8374cc76899c7d129b6e2111002d604c893b46955f4057ab674af0f8ad088,
        0xe534392a02e9b2d726b11907ef13400011a47ef9456565ae1f18eeac0fec8,
        0x4ce7d08656e8eaa6e748e31263eede9000635df5f821e51054ca725d7bd6ff5,
        0x59c9a235c2617900c70482e8c319e0002b454b892a7712a7e608c90ded1a4,
        0xbeb8795a6694e406ccee851e7de9a000f876fd42571aa248ffd824d689239,
        0x4be5be21413fda911678c867614b0e5000d394918396239b8df9cf07befcf11,
        0x178b2d260b02b25b81ec1ed5d0cfd500086a874bf28c003285f24e6d28fb6a,
        0xf86e462941457b94a82967007a0b404c9fa8a66da181b4fafbab524331de5,
        0x535fea0785462f32ca2146f01d16d001824009c0fb6dcd7dc0a4be0ef0f3f,
        0x4c55ebebfb47a3ca74698cfebb0cdf704afbb4f94bada06b01604199d86ebc0,
        0x4c62be41ce799d810c2534dfaac2d9f04cdc99dadf06eaea141f4b60204708f,
        0x4c9e0971fd0726ccc0d83e8e3ea2daf0013a22256f58d22a3be3f9547172f70,
        0x4c7933b67e547720cbdfe1fb2260fdd000a51f6375d0472e074247ef527ef3c,
        0xf6d37a6397460344534f5d6455130000e8663629091f30b4b0f8b158cbd1d,
        0x178a92380c6032ba21897635dac0af00014de6eb27eb3c12206af57e6b4405,
        0x4ce3088c236907feeaaa818ad01af4704be8f5537302accb2a1666d9c75ae01,
        0xa37bf1c548bfc1e4831eab127212d04bea8baeed6895faae9f2bbd24a7171,
        0x4b323904de2b09fd33dcecc0d6bfea5000db8cd46e2139f60165a2156eb4cc4,
        0xa1e8c272398012f2ecc8a61d98115000c38aef746324ef4509f87f27e9e2b,
        0x4ca2e3f4474c7f226e0c1bddbdb8ff404bec2c5aece2c71d9537caebfed2edc,
        0x1931e0e67c127488ddb336a05ed8,
        0x496afa7286721814c5eeae926c41d7fc928d4afb,
        0x9b92bfe2eb7b5e34fd09e20c85037988fd021f8d,
        0x2cbff34657197841eba82c6145983010047f0810a607048303f778981961e41,
        0x3186568d9c14262313cc0630970337801a3e48b78b3beef959014f53a7fb7f0,
        0x1b2d642d26ff7c0fe95b53763ff195503c300efd66a6622f2de539f33fb6008,
        0x822e3becc5a7e3131eec3899539715004478bdde42104e734c6e1813981ff9,
        0x17219e7595af5b43ce97c23f07fb16204cb643b4ca905794401116fda74b86a,
        0x6a3d194dda1def6548f102e7fbdf4c00228853daa068892205975b43b336c5,
        0x34368e34d12206970b5a5b15215d4e300e04c20d65f869d985755c02b95c19c,
        0x1e63e7e964879eaaf11c48d8b40e24f044ababe5a115a639c2aba9387e1f38e,
        0x4bca690c7a298822d46410d007d12b604545f4d4a82fe97be98d0b5d6fef190,
        0x17845e260fba0de57ba2a13b66e2404002d7b7dc5c97a3a27f35b47ad9b67b5,
        0x326670859969575cd2f667d4c5669ab010c9c82a770980a81236653cec3265f,
        0x312ca8de082cad29400f048fff6c67a04b638c88b073527b41f65a95929bf8b,
        0x1813d01c5f277911c9a47f04914a3d0309857aef2a3ebfa73d283c36024c25,
        0x44d441445ab397a38cad7962fce9c260348eae268a137304d218972663ffd75,
        0x34539dd1319b30b7ac10e399b3b2bf6030cdce613727a40ca636a0fb5c7b49f,
        0x14a8cd122b223b278258903498b384900637c1508345b0ed5a380d6834d5f4f,
        0x150d2ae0cbfdcaab36facecc629319600b137c802e983790e8f7f528a7f576c,
        0x623bbcf6008b140be37f870c744d20406fd7b41be05291a22ccc8dc9c8289,
        0x2b29a9651c147b0806257b5d53dc31c0351151097ebc084fbc671a3862c1228,
        0x18a7d221111207af820df29c4e2aad203277b95681435567be3ce70a45ccc43,
        0x1f11d595aa70fcc40570192134201bb0491e585dcb31a6d3c841b2541596a8b,
        0x4ca475564c95b1d6c5e7859682537a802e610792b9030c2c5b80f34e1b076b3,
        0x146b83b53e2332d04f46c2f08037b5804ab946bb44746d920348b49901853d3,
        0xd94694aa18df86cffb7f94ca08b2f40032f9a689d54ac9541fc4225ae7c322,
        0x411e0924b00aec8a8015da233b442350293cf12f5167adbf050f07d4354c663,
        0x392a7c731177a9ecf339aab2b1f1bb5022dc03df3284fbf20af6ffab57aa2d9,
        0x343ca023ef1edfddb0000532ded1823008bbdfbbbed6dc9f00ae0d4655f95d1,
        0x39d12fca9f14aadac8dec3b7742225502b8bab29e40c04b9c0f7dbf492916ff,
        0x13fc11b648347df464943b3d00d0,
    ];
    let account = deploy_fresh(stark_key().public_key, SCHEME_FALCON_512, MODE_HYBRID, key);
    let bare = signature.clone();
    let hybrid = hybrid_signature(SCHEME_FALCON_512, stark_key(), hash, signature);
    assert_ne!(src6(account).is_valid_signature(hash, bare), starknet::VALIDATED);
    assert_ne!(src6(account).is_valid_signature(hash, array![*hybrid.at(2), *hybrid.at(3)]), starknet::VALIDATED);
    println!("hybrid Falcon-512 (Krusty): {}", validate_gas(account, hash, hybrid));
}
